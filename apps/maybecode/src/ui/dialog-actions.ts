export type SessionDialogAction =
  | { readonly type: "resume"; readonly sessionId: string }
  | { readonly type: "rename"; readonly sessionId: string; readonly title: string }
  | { readonly type: "delete"; readonly sessionId: string };

export type ModelDialogAction =
  { readonly type: "switch"; readonly profile: string } | { readonly type: "set-default"; readonly profile: string };
