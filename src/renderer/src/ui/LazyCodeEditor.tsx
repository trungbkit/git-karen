// The code editor, loaded the first time one is shown so CodeMirror stays out of the startup bundle.
import { Suspense, lazy } from 'react'
import type { CodeEditorProps } from '../components/CodeEditor'

export type { CodeBand, CodeEditorHandle, CodeEditorProps } from '../components/CodeEditor'

const CodeEditor = lazy(() => import('../components/CodeEditor'))

export function LazyCodeEditor(props: CodeEditorProps) {
  return (
    <Suspense fallback={<div className={`code-editor ${props.className ?? ''}`} style={props.style} />}>
      <CodeEditor {...props} />
    </Suspense>
  )
}
