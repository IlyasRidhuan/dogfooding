/* UNRUGD · Broadsheet — design tokens.
 * Single source of truth. Never hardcode a hex or font name outside this module.
 */

export const F = {
  serif: '"ABC Arizona Serif", Georgia, serif',
  text:  '"ABC Arizona Text", Georgia, serif',
  sans:  '"ABC Oracle", system-ui, sans-serif',
  mono:  '"MD Thermochrome", "MD Thermochrome Var", ui-monospace, monospace',
} as const;

export const T = {
  bg:        '#F0E6D0',
  cardBg:    '#E8DCBE',

  text:      '#2A1A0A',
  stone:     'rgba(42,26,10,0.58)',
  stoneSoft: 'rgba(42,26,10,0.32)',

  rule:      'rgba(42,26,10,0.22)',
  ruleSoft:  'rgba(42,26,10,0.11)',

  accent:    '#1E5145',
  accent2:   '#8B1A2A',
  alert:     '#8B1A2A',

  statusBg:     '#D4DDD8',
  statusFg:     '#1E5145',
  statusBorder: '#1E5145',

  btnBg:     '#2A1A0A',
  btnFg:     '#F0E6D0',
  btnBullet: '#1E5145',

  grain:   'rgba(42,26,10,0.025)',
  diamond: '#2A1A0A',
} as const;

export type LoanStatus = 'on-track' | 'late' | 'default' | 'paid';
