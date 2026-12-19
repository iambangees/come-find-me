/* Come Find Me — custom inline SVG icons (24px grid, 1.8 stroke, rounded caps). */
(function () {
  "use strict";
  var P = {
    pin: '<path d="M12 21s-7-5.6-7-11a7 7 0 1 1 14 0c0 5.4-7 11-7 11z"/><circle cx="12" cy="10" r="2.8"/>',
    navigation: '<path d="M21 3L10.5 13.5"/><path d="M21 3l-6.8 18-3.7-7.5L3 9.8 21 3z"/>',
    radar: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1" fill="currentColor"/><path d="M12 12L18.5 5.5"/>',
    route: '<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H15a3 3 0 0 0 0-6H9a3 3 0 0 1 0-6h.5" stroke-dasharray="3 3"/>',
    shield: '<path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.4 3.4-5 6.5-5s5.7 1.6 6.5 5"/><circle cx="17.5" cy="9" r="2.8"/><path d="M16 15.2c2.6.2 4.7 1.7 5.4 4.8"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    share: '<circle cx="6" cy="12" r="2.5"/><circle cx="17.5" cy="5.5" r="2.5"/><circle cx="17.5" cy="18.5" r="2.5"/><path d="M8.2 10.8l7-4M8.2 13.2l7 4"/>',
    walk: '<circle cx="13.5" cy="4" r="1.8"/><path d="M13 8l-2.5 4L13 15l1 5"/><path d="M10.5 12L7 14M13 15l-3.5 2L8 21M12 9.5L9 11l-2-.5M13 8l3 2 2.5.5"/>',
    car: '<path d="M4 16l1.6-6A2 2 0 0 1 7.5 8.5h9A2 2 0 0 1 18.4 10L20 16"/><path d="M3 16h18v3.5h-2.5M3 19.5h2.5"/><circle cx="7.5" cy="19" r="1.8"/><circle cx="16.5" cy="19" r="1.8"/><path d="M9.3 19h5.4"/>',
    volume: '<path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11"/>',
    volumeOff: '<path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    x: '<path d="M5 5l14 14M19 5L5 19"/>',
    check: '<path d="M4.5 12.5l5 5L19.5 7"/>',
    play: '<path d="M7 4.5l13 7.5-13 7.5z"/>',
    compass: '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>',
    arrowUp: '<path d="M12 20V5M5.5 11.5L12 5l6.5 6.5"/>',
    turnLeft: '<path d="M20 20v-6a5 5 0 0 0-5-5H6"/><path d="M10 5L6 9l4 4"/>',
    turnRight: '<path d="M4 20v-6a5 5 0 0 1 5-5h9"/><path d="M14 5l4 4-4 4"/>',
    flag: '<path d="M5 21V4"/><path d="M5 4h13l-2.5 4L18 12H5"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M4 4l16 16"/><path d="M9.9 6.2A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.4 3.9M6.1 8A16.4 16.4 0 0 0 2.5 12S6 18 12 18c1.5 0 2.9-.4 4.1-1"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 3.5V8h-4.5"/>',
    heart: '<path d="M12 20.5S4 15.5 4 9.8A4.6 4.6 0 0 1 12 6.7a4.6 4.6 0 0 1 8 3.1c0 5.7-8 10.7-8 10.7z"/>',
    battery: '<rect x="3" y="8" width="15" height="8" rx="2"/><path d="M21 11v2"/><rect x="5.5" y="10.5" width="6" height="3" rx="1" fill="currentColor" stroke="none"/>',
    qr: '<rect x="4" y="4" width="6.5" height="6.5" rx="1"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1"/><path d="M13.5 13.5h3v3h-3zM20 13.5v.01M13.5 20v.01M17 17h3v3h-3z"/>',
    key: '<circle cx="8" cy="15.5" r="4.5"/><path d="M11.3 12.2L20 3.5M16.5 7l3 3M13.8 9.7l2.2 2.2"/>',
    list: '<path d="M8.5 6H21M8.5 12H21M8.5 18H21"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/>',
    locate: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3.5M12 18v3.5M2.5 12H6M18 12h3.5"/>',
    camera: '<path d="M4 8h3l2-2.5h6L17 8h3a1.5 1.5 0 0 1 1.5 1.5V18A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9.5A1.5 1.5 0 0 1 4 8z"/><circle cx="12" cy="13.5" r="3.5"/>',
    scan: '<path d="M4 8V5.5A1.5 1.5 0 0 1 5.5 4H8M16 4h2.5A1.5 1.5 0 0 1 20 5.5V8M20 16v2.5a1.5 1.5 0 0 1-1.5 1.5H16M8 20H5.5A1.5 1.5 0 0 1 4 18.5V16M4 12h16"/>',
    activity: '<path d="M3 12h4l2.5-6 4 12L16 12h5"/>',
    sparkle: '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4L12 3z"/><path d="M19 16.5l.8 2.2L22 19.5l-2.2.8L19 22.5l-.8-2.2L16 19.5l2.2-.8L19 16.5z"/>'
  };
  function icon(name, size) {
    size = size || 22;
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true" focusable="false">' + (P[name] || P.pin) + "</svg>";
  }
  function hydrate(scope) {
    (scope || document).querySelectorAll("[data-icon]").forEach(function (el) {
      el.innerHTML = icon(el.getAttribute("data-icon"), +(el.getAttribute("data-size") || 22));
    });
  }
  window.CFMIcons = { icon: icon, hydrate: hydrate, names: Object.keys(P) };
})();
