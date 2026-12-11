// The one central list of UI modules. A module is added here and nowhere else; a module that is not listed has no routes.
import { a01 } from '../../modules/a01/register'
import { a03 } from '../../modules/a03/register'
import { a05 } from '../../modules/a05/register'
import { a10 } from '../../modules/a10/register'
import type { ModuleRegistration } from './types'

export const modules: readonly ModuleRegistration[] = [a01, a03, a05, a10]
