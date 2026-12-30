// Where to write the name of each point so that names do not cover each other or other points.

export interface Label {
  i: number
  x: number
  y: number // baseline
  lead?: [number, number, number, number] // a line to a name that had to stand further away
}

const SIDES = [[1, 0], [-1, 0], [0, -1], [0, 1], [1, -1], [-1, -1], [1, 1], [-1, 1]] as const

export function placeLabels(points: readonly (readonly [number, number])[], names: readonly string[], width: number, height: number, size: number, only?: readonly number[]): Label[] {
  const used = points.map((q) => [q[0] - 7, q[1] - 7, q[0] + 7, q[1] + 7])
  const found: Label[] = []
  const wanted = only ?? points.map((_, i) => i)
  for (const i of wanted) {
    const q = points[i]
    const w = names[i].length * size + 4
    search: for (const d of [9, 16, 26, 38, 52, 68, 86, 106]) {
      for (const [dx, dy] of SIDES) {
        const x = q[0] + (dx > 0 ? d : dx < 0 ? -d - w : -w / 2)
        const y = q[1] + (dy > 0 ? d : dy < 0 ? -d - size : -size / 2)
        const box = [x, y, x + w, y + size + 3]
        if (box[0] < 0 || box[2] > width || box[1] < 0 || box[3] > height) continue
        if (used.some((u) => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) continue
        used.push(box)
        found.push({ i, x: x + 2, y: y + size, lead: d > 16 ? [q[0], q[1], x + w / 2, y + size / 2] : undefined })
        break search
      }
    }
  }
  return found
}
