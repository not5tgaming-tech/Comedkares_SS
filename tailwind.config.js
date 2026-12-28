/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./static/index.html', './static/api-client.js'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['Manrope', 'Inter', 'sans-serif']
      },
      boxShadow: {
        neon: '0 0 36px rgba(139,92,246,.3)'
      }
    }
  },
  plugins: []
};
