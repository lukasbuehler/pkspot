import type { MatDialogConfig } from "@angular/material/dialog";

/** For dialogs that use `theming/_list-dialog.scss`. */
export const LIST_DIALOG_CONFIG = {
  width: "760px",
  panelClass: "list-dialog-panel",
  maxWidth: "calc(100vw - 24px)",
  maxHeight: "var(--dialog-safe-height)",
  autoFocus: "dialog",
  restoreFocus: true,
} satisfies MatDialogConfig;
