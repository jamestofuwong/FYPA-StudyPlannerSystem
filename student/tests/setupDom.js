require('@testing-library/jest-dom');

// jsdom does not implement scrollIntoView. The Plan Builder calls it 100 ms after a plan is generated, so a test
// passed or crashed depending on whether the page was still mounted when the timer fired (fine on a fast laptop, a
// failure on the slower CI runner). Tests do not check scrolling, so a no-op is enough. This file also runs in the
// node environment, where there is no Element.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = function scrollIntoView() {}
}
