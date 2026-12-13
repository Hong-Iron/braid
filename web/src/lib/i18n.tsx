import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { AppLanguage } from "../types";

export interface I18nContextValue {
  lang: AppLanguage;
  isEn: boolean;
  tr: (en: string, ko: string) => string;
  setLanguage: (lang: AppLanguage) => void;
}

const I18nContext = createContext<I18nContextValue>({
  lang: "en",
  isEn: true,
  tr: (en) => en,
  setLanguage: () => {},
});

export function I18nProvider({
  language,
  onChangeLanguage,
  children,
}: {
  language: AppLanguage;
  onChangeLanguage: (lang: AppLanguage) => void;
  children: ReactNode;
}) {
  const value = useMemo<I18nContextValue>(() => {
    const lang: AppLanguage = language === "ko" ? "ko" : "en";
    return {
      lang,
      isEn: lang === "en",
      tr: (en: string, ko: string) => (lang === "en" ? en : ko),
      setLanguage: onChangeLanguage,
    };
  }, [language, onChangeLanguage]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
