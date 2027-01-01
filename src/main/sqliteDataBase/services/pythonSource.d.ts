// Vite imports the bundled encoder script as text for python -I -c.
declare module '*.py?raw' {
  const source: string
  export default source
}
