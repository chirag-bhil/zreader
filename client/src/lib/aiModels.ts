/** non-chat models a provider's `/models` list is full of — never auto-pick one */
const NON_CHAT_MODEL = /(embed|whisper|tts|audio|speech|moderation|rerank|ocr|dall-e|dalle|stable-diffusion|flux|image|guard)/i

/**
 * The first plausible chat model in a provider's model list. Lets a reader get
 * a working setup from a base URL + API key alone, instead of also having to
 * know which model name to type.
 */
export function pickChatModel(models: string[]): string | null {
  for (const model of models) {
    const id = model.trim()
    if (!id) continue
    if (NON_CHAT_MODEL.test(id)) continue
    return id
  }
  return null
}
