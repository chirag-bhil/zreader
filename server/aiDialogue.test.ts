import { describe, expect, it } from 'vitest'
import {
  autoAssignVoices,
  buildDialoguePrompt,
  parseDialogueResponse,
  resolveSpeakerId,
  type DialogueSegment,
} from './aiDialogue.ts'
import type { TTSVoice } from './tts.ts'

const cast = [
  { id: 'c1', name: 'Vasudeva', norm: 'vasudeva', aliases: ['the ferryman'] },
  { id: 'c2', name: 'Govinda', norm: 'govinda', aliases: [] },
]

describe('buildDialoguePrompt', () => {
  it('lists cast names and aliases but never descriptions (token budget)', () => {
    const prompt = buildDialoguePrompt('Chapter 4', 'chapter text', [
      { name: 'Vasudeva', aliases: ['the ferryman'] },
    ])
    expect(prompt.system).toContain('{"dialogues":[{"quote":"...","speaker":"Name"}]}')
    expect(prompt.system).toContain('verbatim')
    expect(prompt.user).toContain('<chapter-text>')
    expect(prompt.user).toContain('Vasudeva (also: the ferryman)')
  })

  it('handles an empty cast without inventing restrictions', () => {
    const prompt = buildDialoguePrompt('Chapter 1', 'text', [])
    expect(prompt.user).toContain('no cast extracted yet')
  })
})

describe('parseDialogueResponse', () => {
  it('parses quotes and speakers from a valid payload', () => {
    const raw = JSON.stringify({
      dialogues: [
        { quote: '"Why do you wait?"', speaker: 'Govinda' },
        { quote: '"I am waiting."', speaker: 'Narrator' },
      ],
    })
    expect(parseDialogueResponse(raw)).toEqual({
      valid: true,
      dialogues: [
        { quote: '"Why do you wait?"', speaker: 'Govinda' },
        { quote: '"I am waiting."', speaker: 'Narrator' },
      ],
    })
  })

  it('salvages valid JSON wrapped in prose and rejects junk entries', () => {
    const raw = `Sure! {"dialogues":[
      {"quote":"a real one","speaker":"Vasudeva"}
    ]} hope that helps`
    expect(parseDialogueResponse(raw)).toEqual({
      valid: true,
      dialogues: [{ quote: 'a real one', speaker: 'Vasudeva' }],
    })
    expect(parseDialogueResponse(`{"dialogues":[{"quote":"","speaker":"X"}]}`))
      .toMatchObject({ valid: false })
  })

  it('distinguishes a valid empty chapter from malformed output', () => {
    expect(parseDialogueResponse('{"dialogues":[]}')).toEqual({ valid: true, dialogues: [] })
    expect(parseDialogueResponse('no json here')).toMatchObject({ valid: false })
    expect(parseDialogueResponse('{"dialogues":[{"quote":"hello"}]}'))
      .toMatchObject({ valid: false })
  })

  it('reads the shapes providers actually send', () => {
    // fenced output
    const fenced = '```json\n{"dialogues":[{"quote":"\\"Who goes?\\"","speaker":"Kamala"}]}\n```'
    expect(parseDialogueResponse(fenced)).toMatchObject({
      valid: true,
      dialogues: [{ speaker: 'Kamala' }],
    })
    // truncated mid-array (output cap cut it off): completed entries survive
    const truncated = '{"dialogues":[{"quote":"\\"Why do you wait?\\"","speaker":"Govinda"},{"quote":"\\"I am'
    expect(parseDialogueResponse(truncated)).toMatchObject({
      valid: true,
      dialogues: [{ speaker: 'Govinda' }],
    })
    // near-miss entry keys
    expect(parseDialogueResponse('{"dialogues":[{"line":"\\"Go.\\"","character":"Vasudeva"}]}'))
      .toMatchObject({ valid: true, dialogues: [{ speaker: 'Vasudeva' }] })
    // one unreadable entry no longer hides its neighbours
    const mixed = '{"dialogues":[{"quote":"","speaker":"X"},{"quote":"\\"Still waiting.\\"","speaker":"Govinda"}]}'
    expect(parseDialogueResponse(mixed)).toMatchObject({
      valid: true,
      dialogues: [{ speaker: 'Govinda' }],
    })
  })

  it('deduplicates identical speaker+quote pairs', () => {
    const raw = JSON.stringify({
      dialogues: [
        { quote: '"Go."', speaker: 'Govinda' },
        { quote: '"Go."', speaker: 'govinda ' },
      ],
    })
    expect(parseDialogueResponse(raw)).toMatchObject({
      valid: true,
      dialogues: [{ quote: '"Go."', speaker: 'Govinda' }],
    })
  })
})

describe('resolveSpeakerId', () => {
  it('binds known names and aliases, leaves narrator and unknowns unbound', () => {
    expect(resolveSpeakerId('Govinda', cast)).toBe('c2')
    expect(resolveSpeakerId('the ferryman', cast)).toBe('c1')
    expect(resolveSpeakerId('Narrator', cast)).toBeNull()
    expect(resolveSpeakerId('Kamala', cast)).toBeNull()
  })
})

const voice = (id: string, locale: string, gender: string): TTSVoice =>
  ({ id, locale, gender, name: id })

const EN_VOICES = [
  voice('en-US-AriaNeural', 'en-US', 'Female'),
  voice('en-US-AndrewNeural', 'en-US', 'Male'),
  voice('en-US-EmmaNeural', 'en-US', 'Female'),
  voice('en-US-BrianNeural', 'en-US', 'Male'),
  voice('en-GB-SoniaNeural', 'en-GB', 'Female'),
]

describe('autoAssignVoices', () => {
  it('gives distinct voices per gender hint and avoids the narrator voice', () => {
    const map = autoAssignVoices([
      { id: 'c1', name: 'Asha', description: 'She runs the ferry.' },
      { id: 'c2', name: 'Vikram', description: 'He knows the river.' },
      { id: 'c3', name: 'Devi', description: 'She sings.' },
    ], 'en', EN_VOICES, 'en-US-AriaNeural')
    const genderOf = (id: string) => EN_VOICES.find(v => v.id === id)!.gender
    const assigned = Object.values(map).map(v => v.voice)
    expect(new Set(assigned).size).toBe(assigned.length)
    expect(assigned).not.toContain('en-US-AriaNeural')
    expect(genderOf(map.c1!.voice)).toBe('Female')
    expect(genderOf(map.c2!.voice)).toBe('Male')
  })

  it('falls back to any language when the locale pool is too small', () => {
    const map = autoAssignVoices([
      { id: 'c1', name: 'Asha', description: 'She runs the ferry.' },
      { id: 'c2', name: 'Vikram', description: 'He knows the river.' },
      { id: 'c3', name: 'Devi', description: '' },
    ], 'xx', EN_VOICES, null)
    expect(Object.keys(map)).toHaveLength(3)
    expect(new Set(Object.values(map).map(v => v.voice)).size).toBe(3)
  })

  it('is deterministic for identical input', () => {
    const castIn = [{ id: 'c1', name: 'Asha', description: '' }]
    expect(autoAssignVoices(castIn, 'en', EN_VOICES, null))
      .toEqual(autoAssignVoices(castIn, 'en', EN_VOICES, null))
  })
})

describe('segment shape', () => {
  it('keeps the wire contract the client aligns against', () => {
    const segment: DialogueSegment = { quote: '"Why wait?"', speaker: 'Govinda', speakerId: 'c2' }
    expect(segment.speakerId).toBe('c2')
  })
})
