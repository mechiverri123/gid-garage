// Types for case-study-publish.js (the Case Studies tool's rules).
import type { CaseStudy } from './site-pages.js';
type Study = Omit<CaseStudy, 'path' | 'canonical'>;
export const CASE_DATA_PATH: string;
export const SITEMAP_PATH: string;
export function parseCaseData(text: string): Study[];
export function caseDataFile(list: Study[]): string;
export function slugify(s: string): string;
export function validateCaseStudy(cs: Study, opts?: { serviceIds?: string[] }): string[];
export function withStudy(list: Study[], cs: Study): Study[];
export function withoutStudy(list: Study[], slug: string): Study[];
export function sitemapWith(xml: string, slug: string, ymd: string): string;
export function sitemapWithout(xml: string, slug: string): string;
export function looksLikeScreenshot(p: { key?: string; width?: number; height?: number }): boolean;
export function monthOf(ymd: string): string;
