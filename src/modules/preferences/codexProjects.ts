import { config } from "../../../package.json";
import {
  getCodexDefaultProjectIdPref,
  isCodexAppServerModeEnabled,
  setCodexDefaultProjectIdPref,
} from "../../codexAppServer/prefs";
import { listCodexProjects } from "../../codexAppServer/projects";
import { createElement } from "../../utils/domHelpers";
import { t } from "../../utils/i18n";

export function registerCodexProjectPreference(doc: Document) {
  const id = `#${config.addonRef}-codex-app-server-project`;
  const select = doc.querySelector<HTMLSelectElement>(id);
  const button = doc.querySelector<HTMLButtonElement>(`${id}-refresh`);
  const status = doc.querySelector<HTMLElement>(`${id}-status`);
  if (!select || !button || !status) return;

  let requestId = 0;
  let projects: Awaited<ReturnType<typeof listCodexProjects>> | undefined;
  const setStatus = (message: string) => {
    status.textContent = message;
    status.hidden = !message;
  };
  const render = () => {
    const saved = getCodexDefaultProjectIdPref();
    const options = (projects ?? []).map(({ id, name }) =>
      createElement(doc, "option", "", { value: id, textContent: name }),
    );
    // Never rewrite a missing default on refresh. Keep No project available
    // even if the user changed Codex homes or the CLI cannot list projects.
    const missing = saved && !options.some((option) => option.value === saved);
    select.replaceChildren(
      createElement(doc, "option", "", {
        value: "",
        textContent: t("No project"),
      }),
      ...options,
    );
    if (missing) {
      select.appendChild(
        createElement(doc, "option", "", {
          value: saved,
          textContent: t("Saved project unavailable"),
          disabled: true,
        }),
      );
    }
    select.value = saved;
    select.disabled = !saved && !options.length;
    if (projects === undefined) {
      setStatus(
        t("Couldn’t load projects. Check the Codex connection and refresh."),
      );
    } else if (projects === null) {
      setStatus(t("Update Codex to use projects."));
    } else if (missing) {
      setStatus(
        t(
          "The saved project is unavailable. Choose another project or No project.",
        ),
      );
    } else {
      setStatus(
        options.length
          ? ""
          : t("Create a project in Codex, then refresh this list."),
      );
    }
  };

  const refresh = async () => {
    const request = ++requestId;
    if (!isCodexAppServerModeEnabled()) return;
    button.disabled = true;
    select.disabled = true;
    select.setAttribute("aria-busy", "true");
    setStatus(t("Loading projects…"));
    const result = await listCodexProjects().catch(() => undefined);
    if (request !== requestId || !select.isConnected) return;
    projects = result;
    render();
    select.setAttribute("aria-busy", "false");
    button.disabled = false;
  };
  select.addEventListener("change", () => {
    setCodexDefaultProjectIdPref(select.value);
    render();
  });
  button.addEventListener("click", () => void refresh());
  void refresh();
  return refresh;
}
