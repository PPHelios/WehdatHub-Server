(() => {
  "use strict";

  const section = document.getElementById("smart-demos");
  if (!section) return;

  const buttons = section.querySelectorAll(".scenario-options button");
  for (const button of buttons) {
    button.addEventListener("click", () => {
      for (const choice of buttons) {
        const active = choice === button;
        choice.setAttribute("aria-pressed", String(active));
        document.getElementById(choice.getAttribute("aria-controls")).hidden = !active;
      }
    });
  }
})();
