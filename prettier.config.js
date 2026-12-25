/** @type {import("prettier").Config} */
const config = {
	useTabs: true,
	singleQuote: true,
	trailingComma: 'none',
	printWidth: 100,
	plugins: ['prettier-plugin-svelte', 'prettier-plugin-tailwindcss'],
	overrides: [
		{ files: '*.svelte', options: { parser: 'svelte' } },
		{
			// The documents for people who use or run obur (.prettierignore leaves the internal ones out).
			files: ['./README.md', './SECURITY.md', 'docs/**/*.md'],
			excludeFiles: ['tests/**/*.md'],
			options: { useTabs: false, proseWrap: 'always' }
		}
	],
	tailwindStylesheet: './src/routes/layout.css'
};

export default config;
