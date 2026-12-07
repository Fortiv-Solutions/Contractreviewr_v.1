import type { Config } from "tailwindcss";
const config: Config = {
  darkMode: "class",
  content: ["./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        canvas: "#FAF8F5", panel: "#FFFFFF", sunken: "#F3F0EB", line: "#E6E1D8", "line-strong": "#D3CCBF",
        ink: { DEFAULT: "#27251E", soft: "#5E5A50", faint: "#8C877B" },
        brand: { DEFAULT: "#00696A", dark: "#004F50", soft: "#E3F0EF", ring: "#7FB6B5" },
        risk: {
          critical: "#B42318", "critical-bg": "#FDECEA", high: "#C2570C", "high-bg": "#FDF0E3",
          medium: "#9A6B00", "medium-bg": "#FBF3D9", low: "#3B7A57", "low-bg": "#E6F3EB", info: "#4A5F80", "info-bg": "#E9EEF6",
        },
      },
      fontFamily: {
        sans: ["Inter", "Geist", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "Roboto", "sans-serif"],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Consolas", "monospace"],
      },
      borderRadius: { xl: "14px", "2xl": "18px" },
      boxShadow: { card: "0 1px 0 rgba(39,37,30,0.03), 0 1px 2px rgba(39,37,30,0.04)", pop: "0 12px 32px rgba(39,37,30,0.14)" },
      fontSize: { xs: ["12px", "16px"], sm: ["13px", "18px"], base: ["14px", "20px"] },
    },
  },
  plugins: [],
};
export default config;
