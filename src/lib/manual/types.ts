// User manual content model. Shared by the in-app User Manual page and the Word generator,
// so both always show the same text.

/** A text: the same in both languages, or [English, Bahasa Melayu]. */
export type Text = string | readonly [string, string];
export type ManualLang = 'en' | 'ms';

export function tr(text: Text, lang: ManualLang): string {
  if (typeof text === 'string') return text;
  return lang === 'ms' ? text[1] || text[0] : text[0];
}

export interface ManualStep {
  text: Text;
  /** Screenshot key: public/manual/<key>.jpg */
  shot?: string;
}

export type ManualGroupId =
  | 'start' | 'daily' | 'fleet' | 'drivers' | 'checklist' | 'email' | 'maintenance' | 'staff' | 'system' | 'driver';

export interface ManualGroup {
  id: ManualGroupId;
  title: Text;
  /** 'driver' groups are for the phone app; everything else is the Admin Portal */
  audience: 'staff' | 'driver';
}

export interface ManualArticle {
  id: string;
  group: ManualGroupId;
  title: Text;
  /** One sentence: when you need this */
  summary: Text;
  /**
   * Who can do it. A list of permission ids (any one is enough), 'global' (Global Admin only),
   * 'any' (every staff user) or 'driver' (driver accounts on the phone).
   */
  access: readonly string[] | 'global' | 'any' | 'driver';
  /** Some steps ask for the master (security) password */
  masterPassword?: boolean;
  before?: readonly Text[];
  steps: readonly ManualStep[];
  result?: Text;
  notes?: readonly { kind: 'note' | 'tip' | 'warn'; text: Text }[];
  problems?: readonly { problem: Text; fix: Text }[];
  related?: readonly string[];
  /**
   * Button and field names this article tells people to press, exactly as the screen shows them.
   * A test fails when one of them no longer exists in the source code, so the manual cannot go stale.
   */
  labels: readonly string[];
}

export interface ManualTable {
  id: string;
  title: Text;
  intro?: Text;
  head: readonly [Text, Text];
  rows: readonly (readonly [Text, Text])[];
}

/** A staff position as the live permission matrix has it */
export interface ManualRole {
  name: string;
  permissions: readonly string[];
}
