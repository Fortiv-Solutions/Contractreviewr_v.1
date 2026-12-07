# Design

## References studied

| Reference | What was actually inspected | What was taken |
|---|---|---|
| Manufacturing Brain (`manufacturing-brain-v-1.vercel.app`) | Live pages, rendered in a real browser: the "Ask" home screen, the Overview page, the sidebar and header. | A warm off-white canvas, a single deep teal for the active state and primary actions, a prompt-first home screen with suggested questions, a grouped sidebar with a "records" section, a compact header with plant/period scope selectors and search. |
| Refero design reference A (`refero.design/pages/b4729088…`) | **Not inspected.** The page is behind a sign-up wall. The screen preview did not load. | Nothing. No content was invented for it. |
| Refero design reference B (`refero.design/pages/f65e0315…`) | The page's public metadata (Inter typeface; palette: iridium, white smoke, halloween orange, gunmetal gray, sonic silver; "dashboard / home" page type) and the public screenshot of the product it documents. | Tall stacked panels with a thin border and small uppercase-free section labels, light neutral surfaces, orange used sparingly for emphasis and labels, dense data tables with clear hierarchy. |

The product is not a copy of any of these. The palette, layout and interaction choices above were made for a document-centred workspace used for hours at a time.

## Visual system

**Colour** (tokens in `tailwind.config.ts`, applied in `src/app/globals.css`)

- Canvas `#FAF8F5`, panel `#FFFFFF`, sunken `#F3F0EB`, line `#E6E1D8`
- Ink `#27251E` with soft `#5E5A50` and faint `#8C877B` text levels
- Brand teal `#00696A` (primary action, active navigation, focus ring) with dark `#004F50`
- Risk scale, used only for risk and status meaning: critical `#B42318`, high `#C2570C`, medium `#9A6B00`, low `#3B7A57`, informational `#4A5F80`, each with a pale background

Risk colours are never the only signal: every risk and status badge also has a text label, and the risk bars in charts are labelled.

**Type.** The UI uses the system UI font stack (`Inter`, then the platform sans-serif). No web font is loaded, so the rendering depends on what the user has installed. Document text in the viewer uses a serif stack, with extra line height, for readability of long passages. Sizes are 12 to 14 px for most UI text and 16 to 24 px for page titles. Headings are sentence case.

**Layout.** A fixed 248 px sidebar that collapses to 60 px (state saved per browser), a 56 px header with organization, workspace, search, the assistant toggle, notifications, tasks and account, and a content column capped at 1400 px. The assistant opens as a 400 px side panel that can be used alongside any page. The document workspace uses two columns (viewer and analysis) with independent scrolling.

**Interaction principles applied**

- Every table has a visible empty, loading and error state. Errors say what failed and what to do.
- Destructive actions use a confirmation dialog that names what will be lost.
- Actions that change data are confirmed in the assistant before they run.
- Keyboard: Ctrl/Cmd + K opens search and commands; dialogs trap focus and close on Escape; focus rings are visible.
- Motion is limited to a short sidebar transition and progress bars. There are no decorative animations.

## Known gaps in the design work

- Not tested with a screen reader or against WCAG contrast tooling. Colours were chosen to pass common contrast ratios, but this has not been measured.
- Mobile layouts were not designed. The application targets desktop and tablet widths. Below about 900 px the sidebar and two-column document view get cramped.
- No dark mode.
