(() => {
  const story = document.querySelector(".bm");
  const scenes = story.querySelectorAll("[data-buyer-scene]");
  const stages = story.querySelectorAll(".bm-stages button");
  const pick = story.querySelector(".bm-pick");
  const initial = pick.textContent;
  const end = story.querySelector(".bm-end");

  function shortlist(active) {
    pick.textContent = active ? pick.dataset.picked : initial;
    pick.setAttribute("aria-pressed", String(active));
    end.hidden = !active;
  }
  pick.addEventListener("click", () => {
    shortlist(end.hidden);
    if (!end.hidden) end.scrollIntoView({ block: "nearest" });
  });
  story.addEventListener("click", event => {
    const button = event.target.closest("[data-go]");
    if (!button) return;
    const step = Number(button.dataset.go);
    if (!step) shortlist(false);
    scenes.forEach((scene, i) => { scene.hidden = i !== step; });
    stages.forEach((stage, i) => {
      if (i === step) stage.setAttribute("aria-current", "step");
      else stage.removeAttribute("aria-current");
    });
    const title = scenes[step].querySelector("h2");
    title.focus({ preventScroll: true });
    if (title.getBoundingClientRect().top < 0 || scenes[step].getBoundingClientRect().bottom > innerHeight) {
      story.querySelector(".bm-demo").scrollIntoView({ block: "start" });
    }
  });
})();
