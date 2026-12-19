// Defer typesetting and tokenization until the content is near the viewport.
// Source text remains readable while assets load or if rendering fails.
(() => {
  let mathReady;
  function loadMath() {
    if (!mathReady) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = "/katex/katex.css";
      const js = document.createElement("script");
      js.src = "/katex/katex.js";
      mathReady = Promise.all([css, js].map(el => new Promise((resolve, reject) => {
        el.onload = resolve;
        el.onerror = reject;
        document.head.append(el);
      }))).catch(error => {
        css.remove();
        js.remove();
        mathReady = undefined;
        throw error;
      });
    }
    return mathReady;
  }

  const visible = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting) continue;
      visible.unobserve(target);
      target.render();
    }
  }, { rootMargin: "300px" });

  customElements.define("wl-render", class extends HTMLElement {
    connectedCallback() {
      this.source ??= this.textContent;
      if (!this.ready) visible.observe(this);
    }

    disconnectedCallback() {
      visible.unobserve(this);
    }

    update(template) {
      const kind = template.dataset.kind;
      const source = template.textContent;
      if (kind === this.dataset.kind && this.source === source) return;
      this.dataset.kind = kind;
      this.textContent = this.source = source;
      this.ready = false;
      visible.observe(this);
    }

    async render() {
      const { source } = this;
      const kind = this.dataset.kind;
      const current = () => this.isConnected && this.source === source && this.dataset.kind === kind;
      try {
        if (kind.startsWith("code:")) {
          const html = await WindlineHighlight.highlightFence(kind.slice(5), source);
          if (!current()) return;
          if (html) this.innerHTML = html;
        } else {
          if (source.length > 4096) return;
          await loadMath();
          if (!current()) return;
          window.katex.render(source, this, {
            displayMode: kind === "display", trust: false, strict: "error", maxExpand: 500, maxSize: 10,
          });
        }
        this.ready = true;
      } catch {
        if (current()) this.textContent = source;
      }
    }
  });
})();
