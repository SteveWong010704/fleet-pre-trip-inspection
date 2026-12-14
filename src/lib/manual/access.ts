import { ADMIN_FEATURES } from '../../types';
import { MANUAL_ARTICLES, MANUAL_GROUPS } from './articles';
import type { ManualArticle, ManualLang, ManualRole } from './types';

const GLOBAL = 'Global Admin';

/** Feature label shown in the permission matrix, e.g. 'Vehicles Catalog' */
export function featureLabel(id: string): string {
  return ADMIN_FEATURES.find((f) => f.id === id)?.label || id;
}

/** True when a staff user with these permissions can do the article */
export function canDo(article: ManualArticle, permissions: readonly string[], isGlobalAdmin: boolean): boolean {
  if (article.access === 'any' || article.access === 'driver') return true;
  if (isGlobalAdmin) return true;
  if (article.access === 'global') return false;
  return article.access.some((p) => permissions.includes(p));
}

export interface WhoCanDo {
  /** What is needed, in words */
  need: string;
  /** Positions that have it (Global Admin first) */
  positions: string[];
}

/** "Who can do this", read from the live permission matrix (or the default positions). */
export function whoCanDo(article: ManualArticle, roles: readonly ManualRole[], lang: ManualLang): WhoCanDo {
  const ms = lang === 'ms';
  if (article.access === 'driver') {
    return { need: ms ? 'Akaun pemandu (dalam telefon)' : 'A driver account (on the phone)', positions: ['SALESMAN', 'DRIVER', 'SPV', 'SENIOR SPV', 'EXECUTIVE SPV', 'DELIVERY', 'ATS', 'SPARE FEEDER'] };
  }
  if (article.access === 'any') {
    return { need: ms ? 'Mana-mana akaun kakitangan' : 'Any staff account', positions: [ms ? 'Semua jawatan' : 'All positions'] };
  }
  if (article.access === 'global') {
    return { need: ms ? 'Global Admin sahaja' : 'Global Admin only', positions: [GLOBAL] };
  }
  const access = article.access;
  const labels = access.map((p) => `"${featureLabel(p)}"`).join(ms ? ' atau ' : ' or ');
  const positions = [GLOBAL, ...roles
    .filter((r) => r.name.toLowerCase() !== GLOBAL.toLowerCase() && access.some((p) => r.permissions.includes(p)))
    .map((r) => r.name)];
  return { need: ms ? `Kebenaran ${labels}` : `The ${labels} permission`, positions };
}

export function articleById(id: string): ManualArticle | undefined {
  return MANUAL_ARTICLES.find((a) => a.id === id);
}

/** Articles of one audience, in group order */
export function articlesFor(audience: 'staff' | 'driver'): ManualArticle[] {
  const groups = MANUAL_GROUPS.filter((g) => g.audience === audience).map((g) => g.id);
  return groups.flatMap((g) => MANUAL_ARTICLES.filter((a) => a.group === g));
}
