/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './account.html', './admin.html', './js/**/*.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      colors: {
        offwhite: '#F7F7F5',
        obsidian: '#111111',
        vermilion: '#FF4D1C',
        darkbg: '#0A0A0C',
        darkcard: '#141418',
        darkborder: '#24242B',
      },
      opacity: {
        6: '0.06',
        8: '0.08',
        12: '0.12',
      },
    },
  },
  plugins: [],
};
