import type { Lesson } from './api'
import type { Key } from './i18n'

/** An open choice slot: a keuze-uur the student has not picked a lesson for yet. */
export function isOpenChoice(l: Lesson): boolean {
  return l.type === 'choice' && l.subjects.length === 0 && !l.note
}

/** The title to show: an open choice slot is named in the app's own language. */
export function lessonTitle(l: Lesson, t: (key: Key) => string): string {
  return isOpenChoice(l) ? t('choiceOpenTitle') : l.title
}
