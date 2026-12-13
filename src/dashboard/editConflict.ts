import { t } from "src/i18n";

export class EditConflict extends Error {
  constructor() {
    super(t("dashboard.editConflict"));
  }
}
