export class EventEmitter<T = unknown> {
  event = () => ({ dispose: () => {} });
  fire(_data?: T): void {}
  dispose(): void {}
}

export class DebugAdapterInlineImplementation {
  constructor(public readonly impl: unknown) {}
}

export class Range {
  constructor(
    public readonly startLine: number,
    public readonly startChar: number,
    public readonly endLine: number,
    public readonly endChar: number,
  ) {}
}

export const window = {
  createOutputChannel: () => ({ show() {}, appendLine() {}, dispose() {} }),
  createTextEditorDecorationType: () => ({ dispose() {} }),
  showInformationMessage: () => Promise.resolve(undefined),
  showWarningMessage: () => Promise.resolve(undefined),
  showErrorMessage: () => Promise.resolve(undefined),
  visibleTextEditors: [],
};

export const workspace = {
  findFiles: () => Promise.resolve([]),
  getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
};
