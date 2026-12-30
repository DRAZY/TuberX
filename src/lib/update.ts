import { t } from '@/lib/i18n'

/** The main process holds the download at 99 until the file is checked and ready to install. */
export const updatePreparing = (percent: number): boolean => percent >= 99

export function updateProgressText(percent: number): string {
  return updatePreparing(percent) ? t('update.preparing') : t('update.downloading', { percent })
}
