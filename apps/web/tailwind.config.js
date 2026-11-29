/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: 'rgb(var(--c-bg) / <alpha-value>)',
        surface: 'rgb(var(--c-surface) / <alpha-value>)',
        raised: 'rgb(var(--c-raised) / <alpha-value>)',
        border: 'rgb(var(--c-border) / <alpha-value>)',
        text: 'rgb(var(--c-text) / <alpha-value>)',
        muted: 'rgb(var(--c-muted) / <alpha-value>)',
        accent: 'rgb(var(--c-accent) / <alpha-value>)',
        accent2: 'rgb(var(--c-accent2) / <alpha-value>)',
        neon: 'rgb(var(--c-neon) / <alpha-value>)',
        chart: 'rgb(var(--c-chart) / <alpha-value>)',
        faint: 'rgb(var(--c-faint) / <alpha-value>)',
        edge: 'rgb(var(--c-edge) / <alpha-value>)',
        brand: 'rgb(var(--c-brand) / <alpha-value>)',
        brandink: 'rgb(var(--c-brandink) / <alpha-value>)',
        soft: 'rgb(var(--c-soft) / <alpha-value>)',
        ok: 'rgb(var(--c-ok) / <alpha-value>)',
        okbg: 'rgb(var(--c-okbg) / <alpha-value>)',
        warn: 'rgb(var(--c-warn) / <alpha-value>)',
        warnbg: 'rgb(var(--c-warnbg) / <alpha-value>)',
        bad: 'rgb(var(--c-bad) / <alpha-value>)',
        badbg: 'rgb(var(--c-badbg) / <alpha-value>)',
        info: 'rgb(var(--c-info) / <alpha-value>)',
        infobg: 'rgb(var(--c-infobg) / <alpha-value>)',
        greendeep: '#0B3D2E',
        greenmid: '#146C43',
      },
      fontFamily: {
        sans: ['-apple-system', 'Segoe UI', 'Inter', 'Roboto', 'sans-serif'],
        heading: ['-apple-system', 'Segoe UI', 'Inter', 'Roboto', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgb(16 42 30 / 0.05)',
      },
      keyframes: {
        float: {
          '0%, 100%': { transform: 'translateY(0)' },
          '50%': { transform: 'translateY(-12px)' },
        },
        shimmer: {
          '0%': { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'pulse-glow': {
          '0%, 100%': { boxShadow: '0 0 0 0 rgb(var(--c-neon) / 0.35)' },
          '50%': { boxShadow: '0 0 18px 4px rgb(var(--c-neon) / 0.18)' },
        },
        marquee: {
          '0%': { transform: 'translateX(0)' },
          '100%': { transform: 'translateX(-50%)' },
        },
        'marquee-reverse': {
          '0%': { transform: 'translateX(-50%)' },
          '100%': { transform: 'translateX(0)' },
        },
        'flow-dash': {
          to: { strokeDashoffset: '-24' },
        },
        'spin-slow': {
          to: { transform: 'rotate(360deg)' },
        },
      },
      animation: {
        float: 'float 7s ease-in-out infinite',
        'float-slow': 'float 11s ease-in-out infinite',
        shimmer: 'shimmer 2.5s linear infinite',
        'pulse-glow': 'pulse-glow 2.4s ease-in-out infinite',
        marquee: 'marquee 36s linear infinite',
        'marquee-slow': 'marquee 48s linear infinite',
        'marquee-reverse': 'marquee-reverse 44s linear infinite',
        'flow-dash': 'flow-dash 1.1s linear infinite',
        'spin-slow': 'spin-slow 14s linear infinite',
      },
    },
  },
  plugins: [],
};
