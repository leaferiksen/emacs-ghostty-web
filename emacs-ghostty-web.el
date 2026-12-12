;;; emacs-ghostty-web.el --- OSC 52 for emacs-ghostty-web frames  -*- lexical-binding: t; -*-

;; Author: Leaf Eriksen <leaferiksen@gmail.com>
;; License: MIT (see LICENSE)

;;; Commentary:

;; Load from init.el to give browser tabs copy-out; paste (Cmd-V) already
;; works without it:
;;
;;     (load "~/Git/emacs-ghostty-web/emacs-ghostty-web.el" t)
;;
;; Why: web terminal frames are created by bin/shell's `emacsclient -t',
;; tagged with an `emacs-ghostty-web' frame parameter (its -F flag).  That
;; tab's emulator answers Emacs's capability probe without mode 52, so
;; xterm.el declines OSC 52 and every kill dies in the kill ring even
;; though the tab's clipboard is right there.  Setting the terminal
;; parameter xterm.el would have set makes every kill leave as OSC 52,
;; which the emacs-ghostty-web client lifts onto the macOS clipboard.
;; Tagging keeps this to tab frames only: other tty clients keep xterm.el's
;; own verdict about touching that clipboard.
;;
;; Heads-up: `xterm--set-selection' is xterm.el internal, not API — an
;; upstream rename turns this silently inert (kills stay in the ring).

;;; Code:

(defun my/finish-egw-frame (frame)
  "Turn on OSC 52 for the emacs-ghostty-web terminal FRAME."
  (when (frame-parameter frame 'emacs-ghostty-web)
    (let ((terminal (frame-terminal frame)))
      (when (terminal-live-p terminal)
        (set-terminal-parameter terminal 'xterm--set-selection t)))))

(add-hook 'after-make-frame-functions #'my/finish-egw-frame)

(provide 'emacs-ghostty-web)
;;; emacs-ghostty-web.el ends here
