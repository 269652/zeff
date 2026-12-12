import { definePlugin } from "../define";

/** TYPO3: what it is and what it brings (its manifest). */
export default definePlugin({
  id: "typo3",
  order: 75,
  name: "TYPO3",
  description: "For projects with a TYPO3 backend: Zeff signs in to it with TYPO3's own login fields, and an agent testing on the test system makes its test pages and content through TYPO3's record saving — no clicking through the backend's forms. Other projects see none of it.",
  category: "app",
  defaultInstalled: true,
  dependsOn: ["workspace"],
});
