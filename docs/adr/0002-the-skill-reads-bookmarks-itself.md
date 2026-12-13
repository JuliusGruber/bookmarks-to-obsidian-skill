# The skill reads bookmarks itself, without the gateway

The skill needs nothing outside its own folder except an installed Chrome. It
reads the bookmark tree straight from the Dedicated Chrome, the same window it
already starts to render articles, instead of asking the separate
`chrome-bookmarks-gateway` service for it. We chose this because the gateway was
the only part a new user had to clone, build and configure by hand, and the
importer used one read call of a service built for reading, editing and
streaming bookmarks.

## Considered Options

- **The gateway in a Docker container.** This was the first design. Dropped
  because it required Docker and a proxy between the container and Chrome.
- **The gateway as a native Node process, located through a `gatewayEntry`
  setting.** This was the second design. Dropped because the user still had to
  clone and build a second repository, and nothing pinned which gateway build
  the skill ran against.
- **Merging the gateway repository into this one.** Dropped because the setup
  step would remain (the build would still have to be copied into the skill
  folder), it would bring a TypeScript build and Docker tests into a repo that
  has neither, and it would cut the gateway's link to the project it was forked
  from.
- **Copying the gateway's built file into the skill folder.** Dropped because it
  keeps a second process to start and stop, and a copied build that goes stale.

## Consequences

- The importer only reads bookmarks. Editing, moving and deleting them stays the
  job of the gateway and its own skill; the importer does not start, probe or
  stop a gateway.
- The Dedicated Chrome belongs to the importer, which closes it when a session
  ends. A gateway pointed at that same Chrome loses its browser at that moment.
- Chrome offers no signal that bookmark sync has caught up. After starting the
  Dedicated Chrome the skill waits for the tree to stop changing, which is a
  heuristic: a bookmark saved moments before an import can still be missed.
- The read depends on Chrome's own bookmarks page exposing the bookmarks API. If
  a Chrome release changes that, the skill breaks until the read is adapted.
