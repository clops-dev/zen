// Light or dark, for every page of the site. Loaded before the page is drawn, so
// it never flashes. Follows the computer until the visitor chooses.
(function () {
  var key = "nezcode-theme"
  var root = document.documentElement
  var media = matchMedia("(prefers-color-scheme: dark)")
  function saved() {
    try { return localStorage.getItem(key) } catch (err) { return null }
  }
  function apply() {
    var dark = (saved() || (media.matches ? "dark" : "light")) === "dark"
    root.classList.toggle("dark", dark)
    root.classList.toggle("light", !dark)
  }
  apply()
  media.addEventListener("change", apply)
  addEventListener("storage", apply)
  document.addEventListener("click", function (event) {
    if (!event.target.closest || !event.target.closest("[data-theme-toggle]")) return
    try { localStorage.setItem(key, root.classList.contains("dark") ? "light" : "dark") } catch (err) { console.warn("The theme is not remembered.", err) }
    if (saved()) return apply()
    root.classList.toggle("light", !root.classList.toggle("dark"))
  })
})()
