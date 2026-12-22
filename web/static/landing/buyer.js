(() => {
  const story = document.querySelector(".bm");
  const scenes = story.querySelectorAll("[data-buyer-scene]");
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
    if (title.getBoundingClientRect().top < 0 || scenes[step].getBoundingClientRect().bottom > innerHeight) {
      story.querySelector(".bm-demo").scrollIntoView({ block: "start" });
    }
  });
})();
