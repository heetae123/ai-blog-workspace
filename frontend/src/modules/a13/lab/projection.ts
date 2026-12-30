// Many numbers drawn as two: the directions in which the points differ most (principal components, each with its largest
// part positive), and how alike two places are.
import { row, type Net } from './engine'
import { GROUP_OF, V, VERBS } from './words'

/** Eigenvalues and eigenvectors of a symmetric n x n matrix by Jacobi rotations, the largest first. */
function eigen(m: Float64Array, n: number): { value: number; vector: Float64Array }[] {
  const a = m.slice()
  const v = new Float64Array(n * n)
  for (let i = 0; i < n; i++) v[i * n + i] = 1
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += a[i * n + j] ** 2
    if (off < 1e-24) break
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        const apq = a[p * n + q]
        if (Math.abs(apq) < 1e-300) continue
        const theta = (a[q * n + q] - a[p * n + p]) / (2 * apq)
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
        const c = 1 / Math.sqrt(t * t + 1)
        const s = t * c
        for (let k = 0; k < n; k++) {
          const kp = a[k * n + p]
          const kq = a[k * n + q]
          a[k * n + p] = c * kp - s * kq
          a[k * n + q] = s * kp + c * kq
        }
        for (let k = 0; k < n; k++) {
          const pk = a[p * n + k]
          const qk = a[q * n + k]
          a[p * n + k] = c * pk - s * qk
          a[q * n + k] = s * pk + c * qk
          const vp = v[k * n + p]
          const vq = v[k * n + q]
          v[k * n + p] = c * vp - s * vq
          v[k * n + q] = s * vp + c * vq
        }
      }
  }
  return Array.from({ length: n }, (_, i) => ({ value: a[i * n + i], vector: Float64Array.from({ length: n }, (__, k) => v[k * n + i]) })).sort((x, y) => y.value - x.value)
}

export const dot = (u: ArrayLike<number>, v: ArrayLike<number>) => {
  let sum = 0
  for (let i = 0; i < u.length; i++) sum += u[i] * v[i]
  return sum
}
export const length = (u: ArrayLike<number>) => Math.sqrt(dot(u, u))
export const cosine = (u: ArrayLike<number>, v: ArrayLike<number>) => dot(u, v) / (length(u) * length(v) || 1)

export interface Principal {
  mean: Float64Array
  axes: Float64Array[]
  held: number // share of the differences that these directions keep
}

/** The mean of the points and the `k` directions in which they differ most. Each direction has its largest entry positive. */
export function principal(rows: readonly ArrayLike<number>[], k: number): Principal {
  const n = rows.length
  const d = rows[0].length
  const mean = new Float64Array(d)
  for (const r of rows) for (let j = 0; j < d; j++) mean[j] += r[j] / n
  const x = rows.map((r) => Float64Array.from({ length: d }, (_, j) => r[j] - mean[j]))
  // Of the two products, the smaller matrix: numbers by numbers, or points by points.
  const wide = d > n
  const size = wide ? n : d
  const m = new Float64Array(size * size)
  for (let i = 0; i < size; i++)
    for (let j = i; j < size; j++) {
      let sum = 0
      if (wide) sum = dot(x[i], x[j])
      else for (const r of x) sum += r[i] * r[j]
      m[i * size + j] = m[j * size + i] = sum
    }
  const found = eigen(m, size)
  const total = found.reduce((s, e) => s + Math.max(0, e.value), 0)
  const axes = Array.from({ length: k }, (_, a) => {
    const axis = new Float64Array(d)
    if (a >= found.length || found[a].value < 1e-12) return axis
    if (wide) for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) axis[j] += (x[i][j] * found[a].vector[i]) / Math.sqrt(found[a].value)
    else axis.set(found[a].vector)
    let largest = 0
    for (let j = 1; j < d; j++) if (Math.abs(axis[j]) > Math.abs(axis[largest])) largest = j
    if (axis[largest] < 0) for (let j = 0; j < d; j++) axis[j] = -axis[j]
    return axis
  })
  return { mean, axes, held: found.slice(0, k).reduce((s, e) => s + e.value, 0) / (total || 1) }
}

export const rowsOf = (net: Net) => Array.from({ length: V }, (_, w) => row(net.a, w, net.cells))

/** How the word map looks at the places: taken from one network, then used for others too. */
export interface Basis {
  mean: Float64Array
  axes: Float64Array[]
  size: number
}
export function basisOf(rows: readonly ArrayLike<number>[]): Basis {
  const { mean, axes } = principal(rows, 3)
  let size = 0
  for (const r of rows) for (const axis of axes) size = Math.max(size, Math.abs(dot(r, axis) - dot(mean, axis)))
  return { mean, axes, size: size || 1 }
}
export type Point = readonly [number, number]
export const placeOf = (values: ArrayLike<number>, basis: Basis): Point => [0, 1].map((i) => (dot(values, basis.axes[i]) - dot(basis.mean, basis.axes[i])) / basis.size) as unknown as Point
export const placesOf = (net: Net, basis: Basis) => rowsOf(net).map((r) => placeOf(r, basis))

export const likeness = (net: Net, i: number, j: number) => cosine(row(net.a, i, net.cells), row(net.a, j, net.cells))

/** Mean likeness of two words of one kind minus that of two words of different kinds: clearly above 0 = kinds came together. */
export function together(net: Net): number {
  const inside: number[] = []
  const outside: number[] = []
  for (let i = 0; i < V; i++)
    for (let j = 0; j < i; j++) {
      if (GROUP_OF[i] !== GROUP_OF[j]) outside.push(likeness(net, i, j))
      else if (GROUP_OF[i] !== VERBS) inside.push(likeness(net, i, j))
    }
  const average = (values: number[]) => values.reduce((s, x) => s + x, 0) / values.length
  return average(inside) - average(outside)
}
/** Above this the screens say that words of a kind are together. */
export const TOGETHER = 0.3
