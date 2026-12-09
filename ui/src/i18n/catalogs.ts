// Every key of a language in one object, for the tests: the start catalog (en.ts, de.ts) and every
// area's catalog (deferred.ts), so the parity and guard tests cover all of them. The app loads the
// start catalog of the language it shows through i18n.ts and each area with the modules that use
// it; this module is not part of the app.
import { de as deStart } from "./de";
import type { DeferredMessages } from "./deferred";
import { en as enStart } from "./en";
import { flatten } from "./flatten";

type Messages = Record<string, string>;
type AllMessages = typeof enStart & DeferredMessages;

const GERMAN = import.meta.glob<Messages>("./de/*.json", { eager: true, import: "default" });
const ENGLISH = import.meta.glob<Messages>("./en/*.json", { eager: true, import: "default" });

export const de = Object.assign({}, deStart, ...Object.values(GERMAN).map(flatten)) as AllMessages;
export const en = Object.assign({}, enStart, ...Object.values(ENGLISH).map(flatten)) as AllMessages;
