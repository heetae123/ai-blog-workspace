// The one central list of UI modules. A module is added here and nowhere else; a module that is not listed has no routes.
import { a01 } from '../../modules/a01/register'
import { a02 } from '../../modules/a02/register'
import { a03 } from '../../modules/a03/register'
import { a05 } from '../../modules/a05/register'
import { a06 } from '../../modules/a06/register'
import { a07 } from '../../modules/a07/register'
import { a08 } from '../../modules/a08/register'
import { a09 } from '../../modules/a09/register'
import { a10 } from '../../modules/a10/register'
import { a11 } from '../../modules/a11/register'
import { a13 } from '../../modules/a13/register'
import type { ModuleRegistration } from './types'

export const modules: readonly ModuleRegistration[] = [a01, a02, a03, a05, a06, a07, a08, a09, a10, a11, a13]
