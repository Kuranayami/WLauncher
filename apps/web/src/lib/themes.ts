export type ThemeId = 'strata' | 'obsidian' | 'amoled' | 'sakura' | 'crimson' | 'emerald';

export interface WLauncherTheme {
  id: ThemeId;
  name: string;
  tagline: string;
  preview: {
    bg: string;
    panel: string;
    accent1: string;
    accent2: string;
  };
  vars: Record<string, string>;
}

export const WLAUNCHER_THEMES: WLauncherTheme[] = [
  {
    id: 'strata',
    name: 'Strata Carbon',
    tagline: 'Minimalist matte carbon monochrome with crisp white accents',
    preview: {
      bg: '#0a0a0b',
      panel: '#141416',
      accent1: '#ffffff',
      accent2: '#a1a1aa',
    },
    vars: {
      '--wl-bg-app': '#0a0a0b',
      '--wl-bg-rail': '#0c0c0e',
      '--wl-bg-panel': '#111113',
      '--wl-bg-elevated': '#18181b',
      '--wl-bg-input': '#0d0d0f',
      '--wl-border': 'rgba(255, 255, 255, 0.08)',
      '--wl-accent': '#f4f4f5',
      '--wl-accent-2': '#ffffff',
      '--wl-btn-text': '#09090b',
      '--wl-btn-shadow': 'rgba(255, 255, 255, 0.14)',
      '--wl-accent-soft': 'rgba(255, 255, 255, 0.09)',
      '--wl-accent-border': 'rgba(255, 255, 255, 0.24)',
      '--wl-ambient': 'rgba(255, 255, 255, 0.035)',
      '--wl-ambient-2': 'rgba(255, 255, 255, 0.02)',
      '--wl-titlebar-bg': '#0c0c0e',
    },
  },
  {
    id: 'obsidian',
    name: 'Obsidian Violet',
    tagline: 'Midnight indigo with solid royal violet accents',
    preview: {
      bg: '#06080f',
      panel: '#0e111d',
      accent1: '#7c3aed',
      accent2: '#8b5cf6',
    },
    vars: {
      '--wl-bg-app': '#06080f',
      '--wl-bg-rail': '#05060b',
      '--wl-bg-panel': '#0c0f1a',
      '--wl-bg-elevated': '#131828',
      '--wl-bg-input': '#080b13',
      '--wl-border': 'rgba(255, 255, 255, 0.08)',
      '--wl-accent': '#7c3aed',
      '--wl-accent-2': '#8b5cf6',
      '--wl-btn-text': '#ffffff',
      '--wl-btn-shadow': 'rgba(124, 58, 237, 0.45)',
      '--wl-accent-soft': 'rgba(124, 58, 237, 0.18)',
      '--wl-accent-border': 'rgba(139, 92, 246, 0.45)',
      '--wl-ambient': 'rgba(124, 58, 237, 0.12)',
      '--wl-ambient-2': 'rgba(124, 58, 237, 0.05)',
      '--wl-titlebar-bg': '#080a14',
    },
  },
  {
    id: 'amoled',
    name: 'AMOLED Midnight',
    tagline: 'True pitch-black OLED immersion with solid cobalt blue',
    preview: {
      bg: '#000000',
      panel: '#080a0f',
      accent1: '#2563eb',
      accent2: '#3b82f6',
    },
    vars: {
      '--wl-bg-app': '#000000',
      '--wl-bg-rail': '#000000',
      '--wl-bg-panel': '#07090e',
      '--wl-bg-elevated': '#10141f',
      '--wl-bg-input': '#05060a',
      '--wl-border': 'rgba(255, 255, 255, 0.09)',
      '--wl-accent': '#2563eb',
      '--wl-accent-2': '#3b82f6',
      '--wl-btn-text': '#ffffff',
      '--wl-btn-shadow': 'rgba(37, 99, 235, 0.45)',
      '--wl-accent-soft': 'rgba(37, 99, 235, 0.18)',
      '--wl-accent-border': 'rgba(59, 130, 246, 0.45)',
      '--wl-ambient': 'rgba(37, 99, 235, 0.10)',
      '--wl-ambient-2': 'rgba(37, 99, 235, 0.04)',
      '--wl-titlebar-bg': '#05070d',
    },
  },
  {
    id: 'sakura',
    name: 'Sakura Neon',
    tagline: 'Tokyo night plum obsidian with solid rose accents',
    preview: {
      bg: '#09060d',
      panel: '#120c19',
      accent1: '#e11d48',
      accent2: '#f43f5e',
    },
    vars: {
      '--wl-bg-app': '#09060d',
      '--wl-bg-rail': '#06040a',
      '--wl-bg-panel': '#110b18',
      '--wl-bg-elevated': '#1b1226',
      '--wl-bg-input': '#0b0711',
      '--wl-border': 'rgba(244, 114, 182, 0.12)',
      '--wl-accent': '#e11d48',
      '--wl-accent-2': '#f43f5e',
      '--wl-btn-text': '#ffffff',
      '--wl-btn-shadow': 'rgba(225, 29, 72, 0.45)',
      '--wl-accent-soft': 'rgba(225, 29, 72, 0.18)',
      '--wl-accent-border': 'rgba(244, 63, 94, 0.48)',
      '--wl-ambient': 'rgba(244, 63, 94, 0.12)',
      '--wl-ambient-2': 'rgba(244, 63, 94, 0.05)',
      '--wl-titlebar-bg': '#0c0712',
    },
  },
  {
    id: 'crimson',
    name: 'Crimson Theater',
    tagline: 'Luxury IMAX velvet dark with solid crimson accents',
    preview: {
      bg: '#090607',
      panel: '#130d0f',
      accent1: '#dc2626',
      accent2: '#ef4444',
    },
    vars: {
      '--wl-bg-app': '#090607',
      '--wl-bg-rail': '#060405',
      '--wl-bg-panel': '#120c0e',
      '--wl-bg-elevated': '#1d1417',
      '--wl-bg-input': '#0c0809',
      '--wl-border': 'rgba(255, 255, 255, 0.09)',
      '--wl-accent': '#dc2626',
      '--wl-accent-2': '#ef4444',
      '--wl-btn-text': '#ffffff',
      '--wl-btn-shadow': 'rgba(220, 38, 38, 0.45)',
      '--wl-accent-soft': 'rgba(220, 38, 38, 0.18)',
      '--wl-accent-border': 'rgba(239, 68, 68, 0.45)',
      '--wl-ambient': 'rgba(220, 38, 38, 0.12)',
      '--wl-ambient-2': 'rgba(220, 38, 38, 0.05)',
      '--wl-titlebar-bg': '#0d0709',
    },
  },
  {
    id: 'emerald',
    name: 'Emerald Synth',
    tagline: 'Sleek dark slate with solid luminous emerald accents',
    preview: {
      bg: '#050a09',
      panel: '#0a1312',
      accent1: '#059669',
      accent2: '#10b981',
    },
    vars: {
      '--wl-bg-app': '#050a09',
      '--wl-bg-rail': '#030706',
      '--wl-bg-panel': '#091211',
      '--wl-bg-elevated': '#11201e',
      '--wl-bg-input': '#060d0c',
      '--wl-border': 'rgba(52, 211, 153, 0.11)',
      '--wl-accent': '#059669',
      '--wl-accent-2': '#10b981',
      '--wl-btn-text': '#ffffff',
      '--wl-btn-shadow': 'rgba(5, 150, 105, 0.45)',
      '--wl-accent-soft': 'rgba(5, 150, 105, 0.18)',
      '--wl-accent-border': 'rgba(16, 185, 129, 0.45)',
      '--wl-ambient': 'rgba(16, 185, 129, 0.12)',
      '--wl-ambient-2': 'rgba(16, 185, 129, 0.05)',
      '--wl-titlebar-bg': '#060e0d',
    },
  },
];

const THEME_STORAGE_KEY = 'wlauncher_theme_v2';

export function getSavedThemeId(): ThemeId {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY) as ThemeId | null;
    if (val && WLAUNCHER_THEMES.some((t) => t.id === val)) {
      return val;
    }
  } catch {
    // ignore
  }
  return 'strata';
}

export function applyTheme(themeId: ThemeId): WLauncherTheme {
  const theme = WLAUNCHER_THEMES.find((t) => t.id === themeId) ?? WLAUNCHER_THEMES[0];
  const root = document.documentElement;
  for (const [k, v] of Object.entries(theme.vars)) {
    root.style.setProperty(k, v);
  }
  root.setAttribute('data-theme', theme.id);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme.id);
  } catch {
    // ignore
  }
  return theme;
}
