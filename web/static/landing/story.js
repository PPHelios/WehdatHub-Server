(() => {
  const story = document.querySelector(".bm");
  const scenes = story.querySelectorAll("[data-scene]");
  const stages = story.querySelectorAll(".bm-stages button");
  story.addEventListener("click", event => {
    const button = event.target.closest("[data-go]");
    if (!button) return;
    const step = Number(button.dataset.go);
    scenes.forEach((scene, i) => { scene.hidden = i !== step; });
    stages.forEach((stage, i) => {
      if (i === step) stage.setAttribute("aria-current", "step");
      else stage.removeAttribute("aria-current");
    });
    const title = scenes[step].querySelector("h2");
    title.focus({ preventScroll: true });
    if (title.getBoundingClientRect().top < 0 || title.getBoundingClientRect().top > innerHeight / 2) {
      story.querySelector(".bm-demo").scrollIntoView({ block: "start" });
    }
  });
})();
