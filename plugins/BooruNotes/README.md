# BooruNotes StashApp Plugin

## Introduction

**BooruNotes** adds booru-style notes directly to images in [Stash](https://stashapp.cc/). It is useful for explaining text, adding translations, or annotating details.

BooruNotes works on individual image pages, Stash's built-in Lightbox, and the alternative reader provided by [MangaTools](https://discourse.stashapp.cc/t/manga-tools/24138).

## Usage

Double-click an empty area of the image to create a note.

Click a note or its tooltip to edit its content and drag the whole note to reposition it, or use the handle to resize it.

Notes are saved as JSON in the `booruNotes` custom field.

## Formatting

Supported tags are `div`, `span`, `font`, `b`, `strong`, `i`, `em`, `u`, `s`, and `br`. `div` and `span` elements may use these inline styles:

- `color`
- `background-color`
- `font-family` (generic or common allowlisted fonts)
- `font-size` (bounded pixel, rem, em, and percentage values)

`font` elements support only a validated `color` attribute, such as `<font color="#843C3D">text</font>`.

Unsupported markup is displayed as text rather than executed. Scripts, event handlers, links, images, URLs, and unsafe CSS properties are not rendered as active content.


## Clearing All Data
Before uninstalling `BooruNotes`, you can remove all `booru_notes` custom field data from your library by running **Settings → Tasks → BooruNotes → Clear all data**.
