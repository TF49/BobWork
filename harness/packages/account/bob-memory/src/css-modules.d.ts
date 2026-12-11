/** CSS module imports resolve to a map from class name to the bundled class name. */
declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}
