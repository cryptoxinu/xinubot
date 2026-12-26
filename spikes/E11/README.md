# E11: a Mac of its own on the host

Brief: `docs/plan/lanes/E11-own-mac-on-host.md`. Built on GitHub's Mac (`swift build` in `vm/`), signed ad hoc with
`vm.entitlements` on the host, run there from a temporary job of the signed-in session (`measure/job.sh`).
`vm/` holds the program on the host and the guest's end of the link; `measure/` the scripts for the questions.
The guest it makes holds nothing of anybody and is removed at the end.
