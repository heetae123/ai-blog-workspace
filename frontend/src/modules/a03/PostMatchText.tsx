/** Search match segments as plain text; matched parts get <mark>. Never HTML (13.6). */
export function Segments({ parts }: { parts: readonly { text: string; hit: boolean }[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.hit ? (
          <mark key={i} className="a03-hit">
            {p.text}
          </mark>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  )
}
