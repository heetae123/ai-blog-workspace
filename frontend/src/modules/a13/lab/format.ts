// How numbers are written on the screens. The minus sign is the typographic one.
import { josa } from './words'

export function num(value: number, digits = 3): string {
  const text = Math.abs(value).toFixed(digits)
  return value < 0 && Number(text) !== 0 ? `−${text}` : text
}
export const signed = (value: number, digits = 3) => (num(value, digits).startsWith('−') ? num(value, digits) : `+${num(value, digits)}`)
/** A negative number in brackets, as it stands inside of a calculation. */
export const bracketed = (value: number, digits = 3) => (num(value, digits).startsWith('−') ? `(${num(value, digits)})` : num(value, digits))
export const percent = (share: number, digits = 1) => `${(share * 100).toFixed(digits)}%`
/** The value as it is shown: what a reader types into a calculator. */
export const shown = (value: number, digits = 3) => Number(value.toFixed(digits))
export const grouped = (value: number) => value.toLocaleString('en-US')
/** The smallest round bound above a tiny number: 3e-11 -> "0.0000000001". */
export function below(value: number): string {
  if (value <= 0) return '0.000000000000001'
  const places = Math.max(0, -Math.ceil(Math.log10(value)))
  return (10 ** -places).toFixed(places)
}
/** "1.43으로", "0.77로": the particle follows the way the last digit is read. */
export const toward = (text: string) => ('036'.includes(text.at(-1)!) ? '으로' : '로')
/** "400자로", "뜻만으로", "0.75로". */
export const by = (text: string) => (/\d$/.test(text) ? text + toward(text) : josa(text, '으로'))
