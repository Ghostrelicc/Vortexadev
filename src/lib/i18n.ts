import { useEffect, useState } from "react";

/**
 * Lightweight console i18n. English strings are the keys and the fallback, so
 * untranslated pages keep working while the shell, navigation and new surfaces
 * can be localized. Only the shell and high-traffic labels are translated for
 * now; adding a language is just adding a dictionary below.
 */
export type Lang = "en" | "fa" | "ru";
export type TextDir = "ltr" | "rtl";

export const LANG_KEY = "ui:lang";
export const LANG_EVENT = "ui:lang-change";

export const LANGUAGES: { code: Lang; label: string; native: string; dir: TextDir }[] = [
  { code: "en", label: "English", native: "English", dir: "ltr" },
  { code: "fa", label: "Persian", native: "فارسی", dir: "rtl" },
  { code: "ru", label: "Russian", native: "Русский", dir: "ltr" },
];

const FA: Record<string, string> = {
  // Navigation groups
  Overview: "نمای کلی",
  Workspace: "فضای کاری",
  Customers: "مشتریان",
  Billing: "صورتحساب",
  Nodes: "سرورها",
  Configs: "پیکربندی‌ها",
  Network: "شبکه",
  System: "سیستم",
  // Navigation items
  Dashboard: "داشبورد",
  "Live sessions": "نشست‌های زنده",
  Alerts: "هشدارها",
  Accounts: "حساب‌ها",
  "Bot clients": "کاربران ربات",
  Plans: "طرح‌ها",
  Support: "پشتیبانی",
  Payments: "پرداخت‌ها",
  "Purchased accounts": "حساب‌های خریداری‌شده",
  Invoices: "فاکتورها",
  Wallet: "کیف پول",
  "Gift coupons": "کدهای هدیه",
  "Redeemed codes": "کدهای استفاده‌شده",
  Referrals: "معرفی‌ها",
  Servers: "سرورها",
  "Node earnings": "درآمد سرورها",
  Providers: "سرویس‌دهندگان",
  Infrastructure: "زیرساخت",
  "Connection profiles": "پروفایل‌های اتصال",
  Protocols: "پروتکل‌ها",
  Hosts: "میزبان‌ها",
  Addresses: "آدرس‌ها",
  CDNs: "شبکه‌های توزیع محتوا",
  "Routing policies": "سیاست‌های مسیریابی",
  Blocklist: "لیست مسدودها",
  Settings: "تنظیمات",
  "Telegram bot": "ربات تلگرام",
  Logs: "گزارش‌ها",
  Backups: "پشتیبان‌ها",
  Updates: "به‌روزرسانی‌ها",
  "Wallet ledger": "دفتر کیف پول",
  // Shell / header
  "Search console": "جستجوی کنسول",
  "Open navigation": "باز کردن منو",
  "Open command palette": "باز کردن پالت فرمان",
  "Close navigation": "بستن منو",
  "Skip to content": "رفتن به محتوا",
  "Expand sidebar": "باز کردن نوار کناری",
  "Collapse sidebar": "بستن نوار کناری",
  "Primary": "اصلی",
  "Main navigation": "ناوبری اصلی",
  "Administrator": "مدیر",
  "Operator console": "کنسول اپراتور",
  "Log out": "خروج",
  "More": "بیشتر",
  "Open all navigation": "باز کردن همه منوها",
  "Live": "زنده",
  "Polling": "نظرسنجی",
  "Install app": "نصب برنامه",
  "Language": "زبان",
  "Online": "آنلاین",
  "Offline": "آفلاین",
  "All servers": "همه سرورها",
  "Keyboard shortcuts": "میانبرهای صفحه‌کلید",
  "Recent": "اخیر",
  "Actions": "عملیات",
  "Matching accounts": "حساب‌های مطابق",
  "Recent accounts": "حساب‌های اخیر",
  "No matches.": "موردی یافت نشد.",
  "New account": "حساب جدید",
  "New Xray account": "حساب Xray جدید",
  "Create plan": "ایجاد طرح",
  "Trial accounts": "حساب‌های آزمایشی",
  "Pending payments": "پرداخت‌های در انتظار",
  "Activity logs": "گزارش فعالیت",
  "Copy subscription link": "کپی لینک اشتراک",
  "Restart panel Xray service": "راه‌اندازی مجدد سرویس Xray",
  "Switch to light theme": "تغییر به پوسته روشن",
  "Switch to dark theme": "تغییر به پوسته تیره",
  "Network overview": "نمای کلی شبکه",
  "Export": "خروجی",
  "Refresh": "به‌روزرسانی",
  "Export CSV": "خروجی CSV",
  "Export Excel": "خروجی اکسل",
  "Copy as Markdown": "کپی به‌صورت Markdown",
  "Copy as table": "کپی به‌صورت جدول",
  "Customize": "شخصی‌سازی",
  "Customize dashboard": "شخصی‌سازی داشبورد",
  "Reset layout": "بازنشانی چیدمان",
  "Translate": "ترجمه",
  "App installed": "برنامه نصب شد",
  "Live fleet throughput": "پهنای باند زنده سرورها",
  "sessions": "نشست",
  "Light theme": "پوسته روشن",
  "Dark theme": "پوسته تیره",
  "You are offline — showing the last loaded data. Actions will resume when the connection returns.": "شما آفلاین هستید — آخرین داده‌های بارگذاری‌شده نمایش داده می‌شود. با بازگشت اتصال، عملیات از سر گرفته می‌شود.",
};

const RU: Record<string, string> = {
  Overview: "Обзор",
  Workspace: "Рабочая область",
  Customers: "Клиенты",
  Billing: "Биллинг",
  Nodes: "Серверы",
  Configs: "Конфигурации",
  Network: "Сеть",
  System: "Система",
  Dashboard: "Панель",
  "Live sessions": "Активные сессии",
  Alerts: "Оповещения",
  Accounts: "Аккаунты",
  "Bot clients": "Клиенты бота",
  Plans: "Тарифы",
  Support: "Поддержка",
  Payments: "Платежи",
  "Purchased accounts": "Купленные аккаунты",
  Invoices: "Счета",
  Wallet: "Кошелёк",
  "Gift coupons": "Подарочные коды",
  "Redeemed codes": "Использованные коды",
  Referrals: "Рефералы",
  Servers: "Серверы",
  "Node earnings": "Доход узлов",
  Providers: "Провайдеры",
  Infrastructure: "Инфраструктура",
  "Connection profiles": "Профили подключения",
  Protocols: "Протоколы",
  Hosts: "Хосты",
  Addresses: "Адреса",
  CDNs: "CDN",
  "Routing policies": "Политики маршрутизации",
  Blocklist: "Чёрный список",
  Settings: "Настройки",
  "Telegram bot": "Telegram-бот",
  Logs: "Журналы",
  Backups: "Резервные копии",
  Updates: "Обновления",
  "Wallet ledger": "История кошелька",
  "Search console": "Поиск по консоли",
  "Open navigation": "Открыть навигацию",
  "Open command palette": "Открыть палитру команд",
  "Close navigation": "Закрыть навигацию",
  "Skip to content": "Перейти к содержимому",
  "Expand sidebar": "Развернуть боковую панель",
  "Collapse sidebar": "Свернуть боковую панель",
  "Primary": "Основная",
  "Main navigation": "Основная навигация",
  "Administrator": "Администратор",
  "Operator console": "Консоль оператора",
  "Log out": "Выйти",
  "More": "Ещё",
  "Open all navigation": "Открыть всё меню",
  "Live": "Онлайн",
  "Polling": "Опрос",
  "Install app": "Установить приложение",
  "Language": "Язык",
  "Online": "Онлайн",
  "Offline": "Офлайн",
  "All servers": "Все серверы",
  "Keyboard shortcuts": "Горячие клавиши",
  "Recent": "Недавние",
  "Actions": "Действия",
  "Matching accounts": "Найденные аккаунты",
  "Recent accounts": "Недавние аккаунты",
  "No matches.": "Ничего не найдено.",
  "New account": "Новый аккаунт",
  "New Xray account": "Новый Xray-аккаунт",
  "Create plan": "Создать тариф",
  "Trial accounts": "Пробные аккаунты",
  "Pending payments": "Ожидающие платежи",
  "Activity logs": "Журнал действий",
  "Copy subscription link": "Копировать ссылку подписки",
  "Restart panel Xray service": "Перезапустить службу Xray",
  "Switch to light theme": "Светлая тема",
  "Switch to dark theme": "Тёмная тема",
  "Network overview": "Обзор сети",
  "Export": "Экспорт",
  "Refresh": "Обновить",
  "Export CSV": "Экспорт CSV",
  "Export Excel": "Экспорт Excel",
  "Copy as Markdown": "Копировать как Markdown",
  "Copy as table": "Копировать как таблицу",
  "Customize": "Настроить",
  "Customize dashboard": "Настроить панель",
  "Reset layout": "Сбросить макет",
  "Translate": "Перевод",
  "App installed": "Приложение установлено",
  "Live fleet throughput": "Текущая пропускная способность",
  "sessions": "сессий",
  "Light theme": "Светлая тема",
  "Dark theme": "Тёмная тема",
  "You are offline — showing the last loaded data. Actions will resume when the connection returns.": "Вы офлайн — показаны последние загруженные данные. Действия возобновятся после восстановления соединения.",
};

const DICTS: Record<Lang, Record<string, string>> = { en: {}, fa: FA, ru: RU };

export function isLang(v: unknown): v is Lang {
  return v === "en" || v === "fa" || v === "ru";
}

export function langMeta(lang: Lang) {
  return LANGUAGES.find((l) => l.code === lang) ?? LANGUAGES[0];
}

export function dirFor(lang: Lang): TextDir {
  return langMeta(lang).dir;
}

export function readLang(): Lang {
  if (typeof window === "undefined") return "en";
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (isLang(stored)) return stored;
    const htmlLang = document.documentElement.lang?.slice(0, 2);
    if (isLang(htmlLang)) return htmlLang;
  } catch { /* private mode */ }
  return "en";
}

export function applyLangToDocument(lang: Lang) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.lang = lang;
  root.dir = dirFor(lang);
  root.classList.toggle("rtl", root.dir === "rtl");
}

export function setLang(lang: Lang) {
  try { localStorage.setItem(LANG_KEY, lang); } catch { /* private mode */ }
  applyLangToDocument(lang);
  if (typeof window !== "undefined") window.dispatchEvent(new Event(LANG_EVENT));
}

export function translate(lang: Lang, text: string): string {
  if (lang === "en") return text;
  return DICTS[lang]?.[text] ?? text;
}

/** Live language state + translator. Syncs across tabs and DOM `dir`. */
export function useLang() {
  const [lang, setLangState] = useState<Lang>("en");
  useEffect(() => {
    const sync = () => {
      const next = readLang();
      setLangState(next);
      applyLangToDocument(next);
    };
    sync();
    window.addEventListener(LANG_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(LANG_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return {
    lang,
    dir: dirFor(lang),
    t: (text: string) => translate(lang, text),
    setLang: (next: Lang) => {
      setLang(next);
      setLangState(next);
    },
  };
}

export const useTranslation = useLang;
