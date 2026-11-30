// Reader Classifieds (netlify/lib/classifieds.mjs draws the pages).
// - "Post your car": shrinks big phone photos before they're sent (the whole
//   ad has to stay under about 6 MB), and stops a second press of the button.
// - Subscribe page: when the classifieds email check didn't find a
//   subscription (/join/?classifieds=not-found), shows the note that says so.
(function () {
  var notFound = document.querySelector("[data-classifieds-not-found]");
  if (notFound && /[?&]classifieds=not-found\b/.test(location.search)) {
    notFound.hidden = false;
    if (typeof window.gtag === "function") window.gtag("event", "classifieds_not_subscriber");
  }

  var form = document.querySelector(".ad-form");
  if (!form) return;
  var button = form.querySelector("[data-submit]");
  var label = button ? button.textContent : "";
  var MAX_SIDE = 1600;
  var busy = 0;

  function shrink(input) {
    var file = input.files && input.files[0];
    if (!file || !/^image\/(jpeg|png|webp)$/i.test(file.type) || file.size < 700000 ||
        typeof DataTransfer === "undefined" || !window.URL) return;
    busy += 1;
    if (button) { button.disabled = true; button.textContent = "Preparing photos..."; }
    var url = URL.createObjectURL(file);
    var img = new Image();
    function finish() {
      busy -= 1;
      if (!busy && button) { button.disabled = false; button.textContent = label; }
    }
    img.onload = function () {
      var scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
      var canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      var ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob(function (blob) {
        try {
          if (blob && blob.size < file.size) {
            var list = new DataTransfer();
            list.items.add(new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }));
            input.files = list.files;
          }
        } catch (e) { /* keep the original photo */ }
        finish();
      }, "image/jpeg", 0.85);
    };
    img.onerror = function () { URL.revokeObjectURL(url); finish(); };
    img.src = url;
  }

  form.querySelectorAll("input[data-shrink]").forEach(function (input) {
    input.addEventListener("change", function () { shrink(input); });
  });

  form.addEventListener("submit", function (event) {
    if (busy) { event.preventDefault(); return; }
    if (button) { button.disabled = true; button.textContent = "Sending your ad..."; }
    if (typeof window.gtag === "function") window.gtag("event", "classified_ad_sent");
  });
})();
