declare module '*.png' {
  const src: string
  export default src
}

declare module '*?raw' {
  const text: string
  export default text
}

/** A stylesheet imported for its side effect (dynamic import('./x.css') loads it as its own chunk). */
declare module '*.css' {}
