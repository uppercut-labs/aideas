// Adds a Copy button to each code block on the public pages. Without this script the blocks are
// plain text; nothing else on the pages depends on it. It runs from its own file because the
// pages' content security policy allows no inline script.
(() => {
  const blocks = document.querySelectorAll(".code-block");
  if (blocks.length === 0) {
    return;
  }
  const status = document.createElement("p");
  status.className = "visually-hidden";
  status.setAttribute("role", "status");
  document.body.append(status);

  const selectText = (element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  for (const block of blocks) {
    const pre = block.querySelector("pre");
    if (!pre) {
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy-button";
    button.textContent = "Copy";
    button.setAttribute("aria-label", `Copy ${pre.getAttribute("aria-label") ?? "code"}`);
    let timer = 0;
    const say = (label, announcement) => {
      button.textContent = label;
      status.textContent = announcement;
      clearTimeout(timer);
      timer = setTimeout(() => {
        button.textContent = "Copy";
        status.textContent = "";
      }, 2000);
    };
    button.addEventListener("click", async () => {
      const text = pre.textContent ?? "";
      try {
        await navigator.clipboard.writeText(text);
        say("Copied", "Copied to the clipboard.");
      } catch {
        // No clipboard access (an insecure page, or the browser said no): select the text so
        // the keyboard shortcut for copy works.
        selectText(pre);
        say("Select", "Text selected. Press Control C or Command C to copy.");
      }
    });
    block.classList.add("has-copy");
    block.append(button);
  }
})();
