"use client";

import React, { useEffect, useRef, useState } from "react";
import Editor, { OnMount } from "@monaco-editor/react";
import type * as Monaco from "monaco-editor";
import type * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";

interface CodePairEditorProps {
  code: string;
  language: string;
  onChange: (value: string) => void;
  ydoc?: Y.Doc | null;
  awareness?: Awareness | null;
}

declare global {
  interface Window {
    __LATEST_EDITOR_CODE__?: string;
    __MONACO_EDITOR_INSTANCE__?: Monaco.editor.IStandaloneCodeEditor | null;
  }
}

function toMonacoLanguage(lang: string): string {
  const normalized = (lang || "java").trim().toLowerCase();
  if (normalized === "cpp" || normalized === "c++") return "cpp";
  if (normalized === "js") return "javascript";
  if (normalized === "py") return "python";
  return normalized;
}

export function CodePairEditor({
  code,
  language,
  onChange,
  ydoc,
  awareness,
}: CodePairEditorProps) {
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof Monaco | null>(null);
  const applyingRemoteRef = useRef(false);
  const decorationsRef =
    useRef<Monaco.editor.IEditorDecorationsCollection | null>(null);
  const onChangeRef = useRef(onChange);
  const [editorReady, setEditorReady] = useState(false);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const setModelTextPreservingCursor = (
    model: Monaco.editor.ITextModel,
    nextValue: string
  ) => {
    if (model.getValue() === nextValue) return;
    applyingRemoteRef.current = true;
    const pos = editorRef.current?.getPosition() ?? null;
    model.setValue(nextValue);
    if (pos && editorRef.current) {
      const line = Math.max(1, Math.min(pos.lineNumber, model.getLineCount()));
      const col = Math.max(1, Math.min(pos.column, model.getLineMaxColumn(line)));
      editorRef.current.setPosition({ lineNumber: line, column: col });
    }
    applyingRemoteRef.current = false;
  };

  const handleEditorDidMount: OnMount = (editor, monacoInstance) => {
    editorRef.current = editor;
    monacoRef.current = monacoInstance;
    window.__MONACO_EDITOR_INSTANCE__ = editor;
    decorationsRef.current = editor.createDecorationsCollection([]);
    setEditorReady(true);

    const model = editor.getModel();
    if (!model) return;

    monacoInstance.editor.setModelLanguage(model, toMonacoLanguage(language));
    if (model.getValue() !== code) {
      setModelTextPreservingCursor(model, code);
    }
    window.__LATEST_EDITOR_CODE__ = model.getValue();
  };

  useEffect(() => {
    if (!editorReady) return;
    const model = editorRef.current?.getModel();
    const monacoInstance = monacoRef.current;
    if (!model || !monacoInstance) return;
    monacoInstance.editor.setModelLanguage(model, toMonacoLanguage(language));
  }, [editorReady, language]);

  useEffect(() => {
    if (!editorReady) return;
    const model = editorRef.current?.getModel();
    if (!model) return;

    if (model.getValue() !== code) {
      setModelTextPreservingCursor(model, code);
      window.__LATEST_EDITOR_CODE__ = code;
    }
  }, [code, editorReady]);

  useEffect(() => {
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!editorReady || !editor || !model || !ydoc) return;

    const yText = ydoc.getText("monaco");

    const contentDisposable = editor.onDidChangeModelContent((e) => {
      const updatedValue = model.getValue();
      window.__LATEST_EDITOR_CODE__ = updatedValue;

      if (applyingRemoteRef.current) return;

      const sortedChanges = [...e.changes].sort(
        (a, b) => b.rangeOffset - a.rangeOffset
      );

      ydoc.transact(() => {
        for (const ch of sortedChanges) {
          if (ch.rangeLength > 0) {
            yText.delete(ch.rangeOffset, ch.rangeLength);
          }
          if (ch.text.length > 0) {
            yText.insert(ch.rangeOffset, ch.text);
          }
        }
      }, "local");

      onChangeRef.current(updatedValue);
    });

    const handleYTextObserver = (
      _event: Y.YTextEvent,
      transaction: Y.Transaction
    ) => {
      if (
        transaction.origin === "local" ||
        transaction.origin === "local-prop"
      ) {
        return;
      }
      const nextValue = yText.toString();
      window.__LATEST_EDITOR_CODE__ = nextValue;
      setModelTextPreservingCursor(model, nextValue);
      onChangeRef.current(nextValue);
    };

    yText.observe(handleYTextObserver);

    return () => {
      contentDisposable.dispose();
      yText.unobserve(handleYTextObserver);
    };
  }, [editorReady, ydoc]);

  useEffect(() => {
    const editor = editorRef.current;
    const monacoInstance = monacoRef.current;
    if (!editorReady || !editor || !monacoInstance || !awareness) return;

    const handleCursorChange = editor.onDidChangeCursorPosition((e) => {
      const model = editor.getModel();
      if (!model) return;
      const offset = model.getOffsetAt(e.position);
      awareness.setLocalStateField("cursor", {
        offset,
        lineNumber: e.position.lineNumber,
        column: e.position.column,
      });
    });

    const renderRemoteCursors = () => {
      const model = editor.getModel();
      if (!model || !decorationsRef.current) return;

      const newDecorations: Monaco.editor.IModelDeltaDecoration[] = [];
      awareness.getStates().forEach((state, clientId) => {
        if (clientId === awareness.clientID) return;
        const cursor = state?.cursor as
          | { lineNumber?: number; column?: number }
          | undefined;
        const user = state?.user as { name?: string } | undefined;
        if (cursor?.lineNumber && cursor?.column) {
          const line = Math.max(
            1,
            Math.min(cursor.lineNumber, model.getLineCount())
          );
          const maxCol = model.getLineMaxColumn(line);
          const col = Math.max(1, Math.min(cursor.column, maxCol));

          newDecorations.push({
            range: new monacoInstance.Range(line, col, line, col),
            options: {
              className: "peer-remote-cursor",
              hoverMessage: {
                value: `${user?.name || "Peer"} (Line ${line})`,
              },
            },
          });
        }
      });

      decorationsRef.current.set(newDecorations);
    };

    awareness.on("change", renderRemoteCursors);
    renderRemoteCursors();

    return () => {
      handleCursorChange.dispose();
      awareness.off("change", renderRemoteCursors);
    };
  }, [awareness, editorReady]);

  return (
    <div className="h-full w-full">
      <Editor
        height="100%"
        language={toMonacoLanguage(language)}
        value={code}
        theme="vs-dark"
        onMount={handleEditorDidMount}
        options={{
          minimap: { enabled: false },
          fontSize: 14,
          automaticLayout: true,
          scrollBeyondLastLine: false,
          wordWrap: "on",
        }}
      />
    </div>
  );
}