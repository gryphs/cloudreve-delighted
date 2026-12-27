import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import Backend from "i18next-http-backend";
import LanguageDetector from "i18next-browser-languagedetector";
import ChainedBackend, { type ChainedBackendOptions } from "i18next-chained-backend";
import LocalStorageBackend from "i18next-localstorage-backend";

i18n
  .use(ChainedBackend)
  .use(LanguageDetector)
  .use(initReactI18next)
  .init<ChainedBackendOptions>({
    fallbackLng: "en-US",
    debug: import.meta.env.DEV,
    ns: ["common", "application", "dashboard"],
    load: "currentOnly",
    defaultNS: "application",
    interpolation: {
      escapeValue: false,
    },
    backend: import.meta.env.DEV
      ? { backends: [Backend] }
      : {
          backends: [LocalStorageBackend, Backend],
          backendOptions: [
            { expirationTime: 7 * 24 * 60 * 60 * 1000, versions: __LOCALE_VERSIONS__ },
            {
              loadPath: ([language]: string[]) => {
                const version = __LOCALE_VERSIONS__[language];
                return "/locales/{{lng}}/{{ns}}.json" + (version ? "?v=" + version : "");
              },
            },
          ],
        },
  });

i18n.on("languageChanged", (lng) => {
  document.documentElement.setAttribute("lang", lng);
});

export const languages = [
  {
    code: "en-US",
    displayName: "English",
  },
  {
    code: "zh-CN",
    displayName: "简体中文",
  },
  {
    code: "zh-TW",
    displayName: "繁體中文",
  },
  {
    code: "ja-JP",
    displayName: "日本語",
  },
  {
    code: "ru-RU",
    displayName: "Русский",
  },
  {
    code: "de-DE",
    displayName: "Deutsch",
  },
  {
    code: "fr-FR",
    displayName: "Français",
  },
  {
    code: "es-ES",
    displayName: "Español",
  },
  {
    code: "pt-BR",
    displayName: "Português",
  },
  {
    code: "it-IT",
    displayName: "Italiano",
  },
  {
    code: "ko-KR",
    displayName: "한국어",
  },
  {
    code: "pl-PL",
    displayName: "Polski",
  },
  {
    code: "ar-AR",
    displayName: "العربية",
  },
];

export default i18n;
