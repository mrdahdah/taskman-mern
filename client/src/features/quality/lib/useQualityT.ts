import i18n from '@/i18n';

/** The quality page is always English: its translations never follow the visitor's app language. */
export const QUALITY_LOCALE = 'en';

export const useQualityT = () => i18n.getFixedT(QUALITY_LOCALE, 'quality');
