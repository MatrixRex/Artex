/** A project's settings and the global ones, as the Settings dialog shows and edits them. */
import { GLOBAL_SETTING_KEYS, PROJECT_SETTING_KEYS, type GlobalSettings, type ProjectSettings, type Settings } from '@studio/core'
import { getSettings, setSettings } from './library.ts'
import type { Project } from './project.ts'
import { queue } from './queue.ts'

export function settingsOf(p: Project): Settings {
  return { ...p.settings(), ...getSettings(), concept_image: p.conceptImage()?.file ?? '' }
}

/** Change settings shared by all projects; anything else in the patch is ignored. */
export function changeGlobalSettings(patch: Record<string, unknown>): GlobalSettings {
  const glob: Partial<GlobalSettings> = {}
  for (const [k, v] of Object.entries(patch)) {
    // Roles are set on the AI providers page, which checks them.
    if (k !== 'roles' && (GLOBAL_SETTING_KEYS as string[]).includes(k)) (glob as Record<string, unknown>)[k] = v
  }
  if (Object.keys(glob).length) {
    setSettings(glob)
    if ('parallel' in glob || 'max_parallel' in glob) queue.resetLimit()
  }
  return getSettings()
}

/** Change some settings: project ones go to the project, the others to the library. */
export function changeSettings(p: Project, patch: Record<string, unknown>) {
  const proj: Partial<ProjectSettings> = {}
  for (const [k, v] of Object.entries(patch)) if ((PROJECT_SETTING_KEYS as string[]).includes(k)) (proj as Record<string, unknown>)[k] = v
  if (Object.keys(proj).length) {
    p.setSettings(proj)
    p.touch()
  }
  changeGlobalSettings(patch)
  return settingsOf(p)
}
