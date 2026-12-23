import sharp from 'sharp'
// Original geometric demo artwork. No external images or account data.
export async function seed(store) {
  if (store.live || store.accounts().length) return
  const artwork = await sharp(
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 640" width="1200" height="640">
 <defs>
 <linearGradient id="sky" x1="0" y1="0" x2="0.15" y2="1"><stop stop-color="#689cfa"/><stop offset=".5" stop-color="#aecffd"/><stop offset=".97" stop-color="#fff0cc"/></linearGradient>
 <linearGradient id="sea" x2="0.15" y2="1"><stop stop-color="#7bbbbc"/><stop offset="1" stop-color="#235b99"/></linearGradient>
 <linearGradient id="land" x2="0.85" y2="1"><stop stop-color="#1e5ab0"/><stop offset="1" stop-color="#123368"/></linearGradient>
 <linearGradient id="b" x2="0.1" y2="1"><stop stop-color="#ffce85"/><stop offset="1" stop-color="#ff865d"/></linearGradient>
 </defs>
 <path fill="url(#sky)" d="M0 0H1200V640H0Z"/>
 <circle cx="834" cy="284" r="120" fill="#fff5d3"/>
 <path d="M0 397L180 242 326 239 452 331 568 349 641 329 691 326 766 354 915 336 1034 245 1160 229 1200 200V480H0Z" fill="#779fda"/>
 <path d="M0 319L140 279 224 318 308 302 381 357 459 363 562 412 818 397 978 361 1132 291 1200 285V495H0Z" fill="#527ec7"/>
 <path d="M0 406H1200V640H0Z" fill="url(#sea)"/>
 <path d="M682 406H988L798 425 912 440 743 451 791 466 631 485 729 463 687 449 834 438 752 427Z" fill="#ffdda3"/>
 <path d="M0 340L91 316 170 358 277 376 404 409 523 434 0 505Z" fill="#2b58a1"/>
 <path d="M1200 313L1089 365 1023 409 845 464 1037 490 1200 459Z" fill="url(#land)"/>
 <path d="M0 355L217 423 311 495 463 531 623 640H0Z" fill="url(#land)"/>
 <path d="M1200 453L1048 482 978 524 736 567 683 640H1200Z" fill="#142f61"/>
 <path d="M0 477L193 500 334 563 496 589 627 640H0Z" fill="#182e5a"/>
 <path d="M0 505L242 562 387 640H0Z" fill="#ff9765"/>
 <path d="M1200 537L1010 552 818 640H1200Z" fill="url(#b)"/>
 <g stroke="#fff" stroke-width="3" opacity=".75"><path d="M365 469h155m-30-12h123m-33 51h140m43-14h161m-209 39h106"/></g>
 <g transform="translate(324 208) rotate(-12)"><path fill="#fff" d="M0 0L205 -36 96 85 71 20Z"/><path fill="#c0daf7" d="M71 20L205 -36 94 39 69 72Z"/><path fill="#4775bb" d="M69 72L94 39 104 52Z"/></g>
 <path fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-dasharray="11 17" d="M-10 138Q140 95 162 209T367 243"/>
 </svg>`),
  )
    .png()
    .toBuffer()
  const image = store.insertImage(
    artwork,
    'image/png',
    'A white paper plane over a coastal mountain range at sunset.',
  )
  const connect = (platform, name, handle) => store.connect(platform, { id: handle, name, handle })
  const x = connect('x', 'Paperplane', '@paperplane'),
    y = connect('x', 'Sundial', '@sundial'),
    z = connect('x', 'Maya Chen', '@mayac'),
    li = connect('linkedin', 'Maya Chen', 'Maya Chen')
  const post = (accountId, ...texts) => ({
    accountId,
    posts: texts.map((text) => ({ text, mediaIds: [] })),
  })
  const add = (title, author, minutes, targets, tags = [], status = 'draft') => {
    const d = store.create({ title, targets, tags })
    const at = new Date(Date.now() - minutes * 60000).toISOString()
    store.run(
      'UPDATE drafts SET author=?,createdAt=?,updatedAt=?,status=?,scheduledAt=?,postedAt=? WHERE id=?',
      author,
      at,
      at,
      status,
      status === 'scheduled' ? new Date(Date.now() + (minutes + 10) * 60000).toISOString() : null,
      status === 'posted' ? at : null,
      d.id,
    )
  }
  const first = post(
    x,
    'Meet Paperplane for Mac.\n\nA quieter place to plan your next trip. Save the places you love, sketch out a route, and take it all offline.',
    'Start a collection on your Mac and it’s already on your phone when you walk out the door.',
  )
  first.posts[0].mediaIds = [image.id]
  add(
    'Introducing Paperplane for Mac',
    'Grokbot',
    4,
    [
      first,
      post(
        li,
        'We built Paperplane for the way we plan trips, with a dozen open tabs and a long list of saved places.\n\nToday we’re bringing it to Mac. Collect your favorite stops, map a route and keep it all with you offline.',
      ),
    ],
    ['Launch'],
  )
  add(
    'A better way to save places',
    'You',
    35,
    [
      post(
        x,
        'The best travel tips are usually buried in a group chat. Now you can save them to your map in one click.',
      ),
    ],
    ['Product'],
  )
  add('Designing for focus', 'Scout', 82, [
    post(
      y,
      'Sundial now keeps your focus blocks in sync with your calendar. Here’s how we handle last-minute changes.',
    ),
  ])
  add(
    'What we learned building offline',
    'You',
    1500,
    [
      post(
        li,
        'When the train goes through a tunnel, the map should still work. That one requirement changed how we built our trip planner.',
      ),
    ],
    ['Engineering'],
  )
  add('Sharing an itinerary', 'Grokbot', 1630, [
    {
      ...post(x, 'Yes, you can share a read-only copy with everyone on your trip.'),
      replyTo: '1234567890',
    },
  ])
  add('Friday build notes', 'You', 2900, [
    post(z, 'This week I spent more time walking with a notebook than sitting at a desk.'),
  ])
  add(
    'Weekend guide',
    'You',
    90,
    [post(x, 'A weekend guide for anyone who likes to leave room for a detour.')],
    [],
    'scheduled',
  )
  add(
    'Weekly update',
    'Scout',
    1600,
    [post(y, 'We added a shortcut to move your next focus block.')],
    [],
    'scheduled',
  )
  add(
    'Map details',
    'You',
    440,
    [post(x, 'Map labels now stay readable at every zoom level.')],
    [],
    'posted',
  )
  add(
    'A small milestone',
    'You',
    1820,
    [post(li, 'We shared our first desktop build with early testers this week.')],
    [],
    'posted',
  )
}
