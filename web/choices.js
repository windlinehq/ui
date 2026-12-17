// Keep the form element as the source of truth. Dynamic provider forms, project
// dialogs and search filters all use the same Windline menu above their layer.
(() => {
  function trigger(event) {
    const el = event.target;
    return el instanceof HTMLSelectElement && !el.disabled && !el.multiple && el.size <= 1 ? el : null;
  }

  function show(select) {
    if (select === menuTrigger) return closeMenu(true);
    const options = Array.from(select.options);
    if (!options.some(option => !option.disabled && !option.hidden)) return;
    const name = select.getAttribute("aria-label") || select.labels?.[0]?.firstChild?.textContent?.trim() || "Choose an option";
    const rows = options.map((option, index) => {
      if (option.hidden || (option.disabled && !option.value)) return "";
      const hint = option.disabled ? option.title : option.getAttribute("aria-description");
      return `<button type="button" role="option" class="mi" data-index="${index}" aria-selected="${option.selected}" ${option.disabled ? "disabled" : ""}>
        <span class="grow">${esc(option.label)}${hint ? `<small>${esc(hint)}</small>` : ""}</span>${icon("check", "ck")}</button>`;
    });
    const pop = openMenu(select, rows.join(""), {
      cls: "choice-menu", role: "listbox", label: name, centered: phone(),
      width: Math.min(innerWidth - 28, phone() ? 360 : Math.max(224, select.offsetWidth)),
      maxHeight: 340, focus: '.mi[aria-selected="true"]:enabled',
    });
    if (!pop.contains(document.activeElement)) $(".mi:enabled", pop)?.focus();
    pop.id = "active-choices";
    select.setAttribute("aria-controls", pop.id);
    onMenu(item => {
      const option = options[Number(item.dataset.index)];
      closeMenu(true);
      if (!option || option.disabled || option.selected || !select.isConnected || select.disabled ||
          select.options[option.index] !== option) return;
      select.selectedIndex = option.index;
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    let prefix = "", last = 0;
    pop.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        closeMenu(true);
      } else if (event.key.length === 1 && event.key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const now = performance.now();
        prefix = (now - last < 600 ? prefix : "") + event.key.toLocaleLowerCase();
        last = now;
        $$(".mi:enabled", pop).find(row => options[row.dataset.index].label.toLocaleLowerCase().startsWith(prefix))?.focus();
      }
    });
  }

  // Cancel the native picker before its mousedown default. The click also
  // covers touch, label activation and assistive technology.
  document.addEventListener("mousedown", event => {
    if (event.button === 0 && trigger(event)) event.preventDefault();
  }, true);
  document.addEventListener("click", event => {
    const select = trigger(event);
    if (!select) return;
    event.preventDefault();
    event.stopPropagation();
    show(select);
  }, true);
  document.addEventListener("keydown", event => {
    const select = trigger(event);
    if (!select || ![" ", "Enter", "ArrowDown", "ArrowUp", "F4"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    show(select);
  }, true);
})();
