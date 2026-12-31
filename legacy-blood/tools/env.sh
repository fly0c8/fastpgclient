# Sourced by build.sh and test.sh. Prefers a system LLVM (19+) that has both clang and ld.lld:
# another toolchain earlier on PATH may ship an older clang or a linker that does not start.
for v in 21 20 19; do
    if [ -x "/usr/lib/llvm-$v/bin/clang" ] && [ -x "/usr/lib/llvm-$v/bin/ld.lld" ]; then
        PATH="/usr/lib/llvm-$v/bin:$PATH"
        export PATH
        break
    fi
done
