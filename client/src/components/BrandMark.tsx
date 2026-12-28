// App logo mark — the same artwork as the browser favicon (client/public/icon.svg).
// The SVG carries its own dark rounded-square background, so no colour fill here.
export function BrandMark() {
  return (
    <img
      className="brand-mark"
      src="/icon.svg"
      width={32}
      height={32}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  )
}
