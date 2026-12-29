import type { ReactNode } from "react";
import { ActionSheetIOS, type AlertButton } from "react-native";
import { create } from "zustand";

// Every question, warning and message in the app goes through here, so they all
// look and work the same: a native sheet on a phone, a sheet or a centred card in
// a browser. `showDialog` takes the same arguments as React Native's Alert.alert.

export interface DialogRequest {
  id: number;
  title: string;
  message?: string;
  buttons: AlertButton[];
  /** A picture above the title. */
  visual?: ReactNode;
  /** Its own content in place of title, message and buttons. Call `close` when done. */
  content?: (close: () => void) => ReactNode;
  onDismiss?: () => void;
}

interface Toast {
  id: number;
  text: string;
  tone: "default" | "error" | "info";
}

interface DialogStore {
  queue: DialogRequest[];
  toast: Toast | null;
}

export const useDialogStore = create<DialogStore>(() => ({ queue: [], toast: null }));

let nextId = 0;

/** iOS presents nothing new while a sheet is still on its way out, and says nothing about it. */
const AFTER_CLOSE_MS = 450;
let closedAt = 0;
let waitingMenu: ReturnType<typeof setTimeout> | undefined;

/** How long the last sheet still needs to be gone, in ms. */
export const untilSheetLeft = () => Math.max(0, closedAt + AFTER_CLOSE_MS - Date.now());

function ask(request: Omit<DialogRequest, "id">) {
  nextId += 1;
  const id = nextId;
  useDialogStore.setState((state) => ({ queue: [...state.queue, { ...request, id }] }));
  return id;
}

export function showDialog(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: { onDismiss?: () => void; visual?: ReactNode },
) {
  ask({
    title,
    message: message?.trim() || undefined,
    buttons: buttons?.length ? buttons : [{ text: "OK" }],
    visual: options?.visual,
    onDismiss: options?.onDismiss,
  });
}

/** A sheet with its own content. `label` names it for screen readers. */
export function showSheet(label: string, content: (close: () => void) => ReactNode, onDismiss?: () => void) {
  ask({ title: label, buttons: [], content, onDismiss });
}

/** What closing without a choice means: the cancel button, or the only button there is. */
export function dismissButton(request: DialogRequest): AlertButton | null {
  return request.buttons.find((button) => button.style === "cancel") ?? (request.buttons.length === 1 ? request.buttons[0] : null);
}

/** The sheet is gone: run what was chosen. Safe to call twice for one sheet. */
export function settleDialog(id: number, chosen: AlertButton | null) {
  const request = useDialogStore.getState().queue.find((entry) => entry.id === id);
  if (!request) return;
  closedAt = Date.now();
  useDialogStore.setState((state) => ({ queue: state.queue.filter((entry) => entry.id !== id) }));
  const button = chosen ?? dismissButton(request);
  if (button) button.onPress?.();
  if (!chosen) request.onDismiss?.();
}

/** At a sign-out: what is open belongs to the last person, and nothing of it is run. */
export function clearDialogs() {
  clearTimeout(waitingMenu);
  if (useDialogStore.getState().queue.length > 0) closedAt = Date.now();
  if (process.env.EXPO_OS === "ios") ActionSheetIOS.dismissActionSheet();
  useDialogStore.setState({ queue: [], toast: null });
}

/** A yes or no question. */
export function askFirst(copy: { title: string; body?: string; confirm: string; destructive?: boolean; visual?: ReactNode }): Promise<boolean> {
  return new Promise((resolve) => {
    showDialog(
      copy.title,
      copy.body,
      [
        { style: "cancel", text: "Cancel", onPress: () => resolve(false) },
        { style: copy.destructive ? "destructive" : "default", text: copy.confirm, onPress: () => resolve(true) },
      ],
      { onDismiss: () => resolve(false), visual: copy.visual },
    );
  });
}

export interface MenuItem {
  label: string;
  destructive?: boolean;
  onPress: () => void;
}

/** A short list of actions: the system's own action sheet on iPhone. */
export function showMenu(title: string, items: MenuItem[]) {
  if (process.env.EXPO_OS === "ios") {
    const destructive = items.flatMap((item, index) => (item.destructive ? [index] : []));
    const show = () =>
      ActionSheetIOS.showActionSheetWithOptions(
        {
          cancelButtonIndex: items.length,
          destructiveButtonIndex: destructive.length > 0 ? destructive : undefined,
          options: [...items.map((item) => item.label), "Cancel"],
          userInterfaceStyle: "dark",
        },
        (index) => items[index]?.onPress(),
      );
    const wait = untilSheetLeft();
    clearTimeout(waitingMenu);
    if (wait > 0) waitingMenu = setTimeout(show, wait);
    else show();
    return;
  }
  showDialog(title, undefined, [
    ...items.map((item) => ({ onPress: item.onPress, style: item.destructive ? ("destructive" as const) : ("default" as const), text: item.label })),
    { style: "cancel" as const, text: "Cancel" },
  ]);
}

/** A short line at the top that goes away by itself. For news that needs no answer. */
export function showToast(text: string, tone: Toast["tone"] = "default") {
  nextId += 1;
  useDialogStore.setState({ toast: { id: nextId, text, tone } });
}

export function clearToast(id: number) {
  useDialogStore.setState((state) => (state.toast?.id === id ? { toast: null } : state));
}
