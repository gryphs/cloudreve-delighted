import { Box } from "@mui/material";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import * as monacoEditor from "monaco-editor/esm/vs/editor/editor.api";
import { useEffect, useRef } from "react";
import "./useWorker.ts";

/**
 * @remarks
 * This will be `IStandaloneEditorConstructionOptions` in newer versions of monaco-editor, or
 * `IEditorConstructionOptions` in versions before that was introduced.
 */
export type EditorConstructionOptions = NonNullable<Parameters<typeof monacoEditor.editor.create>[1]>;

export type EditorWillMount = (monaco: typeof monacoEditor) => void | EditorConstructionOptions;

export type EditorDidMount = (editor: monacoEditor.editor.IStandaloneCodeEditor, monaco: typeof monacoEditor) => void;

export type EditorWillUnmount = (
  editor: monacoEditor.editor.IStandaloneCodeEditor,
  monaco: typeof monacoEditor,
) => void | EditorConstructionOptions;

export type ChangeHandler = (value: string, event: monacoEditor.editor.IModelContentChangedEvent) => void;

export interface MonacoEditorBaseProps {
  /**
   * Width of editor. Defaults to 100%.
   */
  width?: string | number;

  /**
   * Height of editor. Defaults to 100%.
   */
  height?: string | number;

  /**
   * The initial value of the auto created model in the editor.
   */
  defaultValue?: string;

  /**
   * The initial language of the auto created model in the editor. Defaults to 'javascript'.
   */
  language?: string;

  /**
   * Theme to be used for rendering.
   * The current out-of-the-box available themes are: 'vs' (default), 'vs-dark', 'hc-black'.
   * You can create custom themes via `monaco.editor.defineTheme`.
   */
  theme?: string | null;

  /**
   * Optional string classname to append to the editor.
   */
  className?: string | null;
}

export interface MonacoEditorProps extends MonacoEditorBaseProps {
  /**
   * Value of the auto created model in the editor.
   * If you specify `null` or `undefined` for this property, the component behaves in uncontrolled mode.
   * Otherwise, it behaves in controlled mode.
   */
  value?: string | null;

  /**
   * Refer to Monaco interface {monaco.editor.IStandaloneEditorConstructionOptions}.
   */
  options?: monacoEditor.editor.IStandaloneEditorConstructionOptions;

  /**
   * Refer to Monaco interface {monaco.editor.IEditorOverrideServices}.
   */
  overrideServices?: monacoEditor.editor.IEditorOverrideServices;

  /**
   * An event emitted before the editor mounted (similar to componentWillMount of React).
   */
  editorWillMount?: EditorWillMount;

  /**
   * An event emitted when the editor has been mounted (similar to componentDidMount of React).
   */
  editorDidMount?: EditorDidMount;

  /**
   * An event emitted before the editor unmount (similar to componentWillUnmount of React).
   */
  editorWillUnmount?: EditorWillUnmount;

  /**
   * An event emitted when the content of the current model has changed.
   */
  onChange?: ChangeHandler;

  /**
   * An event emitted when the editor is blurred.
   */
  onBlur?: (value: string) => void;

  /**
   * Let the language be inferred from the uri
   */
  uri?: (monaco: typeof monacoEditor) => monacoEditor.Uri;

  minHeight?: string | number;

  onSave?: React.MutableRefObject<() => void>;
}

// ============ Diff Editor ============

export type DiffEditorWillMount = (
  monaco: typeof monacoEditor,
) => void | monacoEditor.editor.IStandaloneEditorConstructionOptions;

export type DiffEditorDidMount = (
  editor: monacoEditor.editor.IStandaloneDiffEditor,
  monaco: typeof monacoEditor,
) => void;

export type DiffEditorWillUnmount = (
  editor: monacoEditor.editor.IStandaloneDiffEditor,
  monaco: typeof monacoEditor,
) => void;

export type DiffChangeHandler = ChangeHandler;

export interface MonacoDiffEditorProps extends MonacoEditorBaseProps {
  /**
   * The original value to compare against.
   */
  original?: string;

  /**
   * Value of the auto created model in the editor.
   * If you specify value property, the component behaves in controlled mode. Otherwise, it behaves in uncontrolled mode.
   */
  value?: string;

  /**
   * Refer to Monaco interface {monaco.editor.IDiffEditorConstructionOptions}.
   */
  options?: monacoEditor.editor.IDiffEditorConstructionOptions;

  /**
   * Refer to Monaco interface {monaco.editor.IEditorOverrideServices}.
   */
  overrideServices?: monacoEditor.editor.IEditorOverrideServices;

  /**
   * An event emitted before the editor mounted (similar to componentWillMount of React).
   */
  editorWillMount?: DiffEditorWillMount;

  /**
   * An event emitted when the editor has been mounted (similar to componentDidMount of React).
   */
  editorDidMount?: DiffEditorDidMount;

  /**
   * An event emitted before the editor unmount (similar to componentWillUnmount of React).
   */
  editorWillUnmount?: DiffEditorWillUnmount;

  /**
   * An event emitted when the content of the current model has changed.
   */
  onChange?: DiffChangeHandler;

  /**
   * Let the language be inferred from the uri
   */
  originalUri?: (monaco: typeof monacoEditor) => monacoEditor.Uri;

  /**
   * Let the language be inferred from the uri
   */
  modifiedUri?: (monaco: typeof monacoEditor) => monacoEditor.Uri;

  onBlur?: (value: string) => void;
}

function processSize(size: number | string) {
  return !/^\d+$/.test(size as string) ? size : `${size}px`;
}

function MonacoEditor({
  width = "100%",
  height = "100%",
  minHeight,
  value,
  defaultValue = "",
  language = "javascript",
  theme,
  options,
  overrideServices,
  editorWillMount,
  editorDidMount,
  editorWillUnmount,
  onChange,
  onBlur,
  className,
  uri,
  onSave,
}: MonacoEditorProps) {
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const updating = useRef(false);
  const handlers = useRef({ onChange, onBlur, onSave, editorWillUnmount });
  handlers.current = { onChange, onBlur, onSave, editorWillUnmount };

  // Create exactly one editor per mount. Keep the latest callbacks without
  // recreating models or losing cursor position on every parent render.
  useEffect(() => {
    if (!container.current) return;
    const finalOptions = { ...options, ...editorWillMount?.(monaco) };
    const initial = value ?? defaultValue;
    const modelUri = uri?.(monaco);
    const existing = finalOptions.model ?? (modelUri && monaco.editor.getModel(modelUri));
    const model = existing ?? monaco.editor.createModel(initial, language, modelUri);
    if (existing && !finalOptions.model) {
      if (model.getValue() !== initial) model.setValue(initial);
      monaco.editor.setModelLanguage(model, language);
    }
    const instance = monaco.editor.create(
      container.current,
      {
        ...(className ? { extraEditorClassName: className } : {}),
        ...finalOptions,
        model,
        ...(theme ? { theme } : {}),
      },
      overrideServices,
    );
    editor.current = instance;
    editorDidMount?.(instance, monaco);
    const change = instance.onDidChangeModelContent((event) => {
      if (!updating.current) handlers.current.onChange?.(instance.getValue(), event);
    });
    const blur = instance.onDidBlurEditorText(() => handlers.current.onBlur?.(instance.getValue()));
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => handlers.current.onSave?.current());

    return () => {
      handlers.current.editorWillUnmount?.(instance, monaco);
      change.dispose();
      blur.dispose();
      instance.dispose();
      editor.current = null;
      if (!existing && !model.isAttachedToEditor()) model.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const instance = editor.current;
    const model = instance?.getModel();
    if (!instance || !model || value == null || value === instance.getValue()) return;
    updating.current = true;
    try {
      instance.pushUndoStop();
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text: value }], () => null);
      instance.pushUndoStop();
    } finally {
      updating.current = false;
    }
  }, [value]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (model) monaco.editor.setModelLanguage(model, language);
  }, [language]);

  useEffect(() => {
    const { model: _model, ...changes } = options ?? {};
    editor.current?.updateOptions({
      ...(className ? { extraEditorClassName: className } : {}),
      ...changes,
    });
  }, [className, options]);

  useEffect(() => {
    editor.current?.layout();
  }, [width, height]);

  useEffect(() => {
    if (theme) monaco.editor.setTheme(theme);
  }, [theme]);

  return (
    <Box
      ref={container}
      style={{ width: processSize(width), height: processSize(height) }}
      sx={{ minHeight: minHeight ?? "calc(100vh - 200px)" }}
      className="react-monaco-editor-container"
    />
  );
}

export default MonacoEditor;
