export type ThemeId = 'obsidian' | 'amoled' | 'sakura' | 'crimson' | 'emerald';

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
    id: 'obsidian',
    name: 'Obsidian Violet',
    tagline: 'Signature Seanime × Discord dark cinema',
    preview: {
      bg: '#06080f',
      panel: '#0e111d',
      accent1: '#7c3aed',
      accent2: '#22d3ee',
    },
    vars: {
      '--wl-bg-app': '#06080f',
      '--wl-bg-rail': '#05060b',
      '--wl-bg-panel': '#0c0f1a',
      '--wl-bg-elevated': '#131828',
      '--wl-bg-input': '#080b13',
      '--wl-border': 'rgba(255, 255, 255, 0.08)',
      '--wl-accent': '#8b5cf6',
      '--wl-accent-2': '#22d3ee',
      '--wl-accent-soft': 'rgba(139, 92, 246, 0.18)',
      '--wl-accent-border': 'rgba(139, 92, 246, 0.45)',
      '--wl-ambient': 'rgba(124, 58, 237, 0.16)',
      '--wl-ambient-2': 'rgba(34, 211, 238, 0.10)',
    },
  },
  {
    id: 'amoled',
    name: 'AMOLED Midnight',
    tagline: 'True pitch-black OLED immersion with ice-blue glow',
    preview: {
      bg: '#000000',
      panel: '#080a0f',
      accent1: '#3b82f6',
      accent2: '#38bdf8',
    },
    vars: {
      '--wl-bg-app': '#000000',
      '--wl-bg-rail': '#000000',
      '--wl-bg-panel': '#07090e',
      '--wl-bg-elevated': '#10141f',
      '--wl-bg-input': '#05060a',
      '--wl-border': 'rgba(255, 255, 255, 0.09)',
      '--wl-accent': '#3b82f6',
      '--wl-accent-2': '#38bdf8',
      '--wl-accent-soft': 'rgba(59, 130, 246, 0.18)',
      '--wl-accent-border': 'rgba(56, 189, 248, 0.45)',
      '--wl-ambient': 'rgba(56, 189, 248, 0.13)',
      '--wl-ambient-2': 'rgba(59, 130, 246, 0.09)',
    },
  },
  {
    id: 'sakura',
    name: 'Sakura Neon',
    tagline: 'Tokyo night plum obsidian with rose-magenta accents',
    preview: {
      bg: '#09060d',
      panel: '#120c19',
      accent1: '#f43f5e',
      accent2: '#d946ef',
    },
    vars: {
      '--wl-bg-app': '#09060d',
      '--wl-bg-rail': '#06040a',
      '--wl-bg-panel': '#110b18',
      '--wl-bg-elevated': '#1b1226',
      '--wl-bg-input': '#0b0711',
      '--wl-border': 'rgba(244, 114, 182, 0.12)',
      '--wl-accent': '#f43f5e',
      '--wl-accent-2': '#d946ef',
      '--wl-accent-soft': 'rgba(244, 63, 94, 0.18)',
      '--wl-accent-border': 'rgba(244, 63, 94, 0.48)',
      '--wl-ambient': 'rgba(244, 63, 94, 0.16)',
      '--wl-ambient-2': 'rgba(217, 70, 239, 0.11)',
    },
  },
  {
    id: 'crimson',
    name: 'Crimson Theater',
    tagline: 'Luxury IMAX velvet dark with crimson & warm gold',
    preview: {
      bg: '#090607',
      panel: '#130d0f',
      accent1: '#e11d48',
      accent2: '#f59e0b',
    },
    vars: {
      '--wl-bg-app': '#090607',
      '--wl-bg-rail': '#060405',
      '--wl-bg-panel': '#120c0e',
      '--wl-bg-elevated': '#1d1417',
      '--wl-bg-input': '#0c0809',
      '--wl-border': 'rgba(255, 255, 255, 0.09)',
      '--wl-accent': '#e11d48',
      '--wl-accent-2': '#f59e0b',
      '--wl-accent-soft': 'rgba(225, 29, 72, 0.18)',
      '--wl-accent-border': 'rgba(245, 158, 11, 0.42)',
      '--wl-ambient': 'rgba(225, 29, 72, 0.15)',
      '--wl-ambient-2': 'rgba(245, 158, 11, 0.09)',
    },
  },
  {
    id: 'emerald',
    name: 'Emerald Synth',
    tagline: 'Sleek dark slate with luminous emerald & teal',
    preview: {
      bg: '#050a09',
      panel: '#0a1312',
      accent1: '#10b981',
      accent2: '#06b6d4',
    },
    vars: {
      '--wl-bg-app': '#050a09',
      '--wl-bg-rail': '#030706',
      '--wl-bg-panel': '#091211',
      '--wl-bg-elevated': '#11201e',
      '--wl-bg-input': '#060d0c',
      '--wl-border': 'rgba(52, 211, 153, 0.11)',
      '--wl-accent': '#10b981',
      '--wl-accent-2': '#06b6d4',
      '--wl-accent-soft': 'rgba(16, 185, 129, 0.18)',
      '--wl-accent-border': 'rgba(16, 185, 129, 0.45)',
      '--wl-ambient': 'rgba(16, 185, 129, 0.15)',
      '--wl-ambient-2': 'rgba(6, 182, 212, 0.10)',
    },
  },
];

const THEME_STORAGE_KEY = 'wlauncher_theme_id';

export function getSavedThemeId(): ThemeId {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY) as ThemeId | null;
    if (val && WLAUNCHER_THEMES.some((t) => t.id === val)) {
      return val;
    }
  } catch {
    // ignore
  }
  return 'obsidian';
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
