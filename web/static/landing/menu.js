(() => {
  const menus = document.querySelectorAll(".feature-menu");
  function closeOutside(event) {
    for (const menu of menus) if (!menu.contains(event.target)) menu.open = false;
  }
  document.addEventListener("click", closeOutside);
  document.addEventListener("focusin", closeOutside);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    for (const menu of menus) if (menu.open) {
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
})();
