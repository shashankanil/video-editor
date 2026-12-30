// Where library files come from: the app's own address in the window, and the page's own in the server's browser.
export const MEDIA = location.protocol === 'https:' ? location.origin : 'media://localhost'
