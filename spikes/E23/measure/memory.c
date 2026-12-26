// memory <pid> <word>...: reads all memory that a process holds, also what is compressed or swapped out, and counts the
// places with one of these words, as they are and in the two-byte form. Needs root and a Mac whose system protection is off.
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { WORDS = 16, LONGEST = 1024, PAGES = 256 };
static unsigned char words[WORDS][LONGEST];
static size_t sizes[WORDS];
static int count, found;

static void add(const char *word) {
  size_t n = strlen(word);
  if (n == 0 || n * 2 > LONGEST || count + 2 > WORDS) exit(2);
  memcpy(words[count], word, n);
  sizes[count++] = n;
  for (size_t i = 0; i < n; i++) words[count][i * 2] = (unsigned char)word[i];
  sizes[count++] = n * 2;
}

int main(int argc, char **argv) {
  if (argc < 3) return 2;
  for (int i = 2; i < argc; i++) add(argv[i]);
  mach_port_t task;
  kern_return_t bad = task_for_pid(mach_task_self(), atoi(argv[1]), &task);
  if (bad) {
    printf("NO IMAGE: %s\n", mach_error_string(bad));
    return 1;
  }
  const size_t page = vm_kernel_page_size;
  // Room for the end of the block before, so that a word across two blocks is found.
  unsigned char *all = malloc(LONGEST + page * PAGES);
  int state[PAGES];
  size_t kept = 0, looked = 0;
  unsigned long long bytes = 0, unread = 0;
  mach_vm_address_t at = 0, next = 0;
  mach_vm_size_t size = 0;
  for (;; at += size) {
    vm_region_extended_info_data_t info;
    mach_msg_type_number_t n = VM_REGION_EXTENDED_INFO_COUNT;
    mach_port_t object = MACH_PORT_NULL;
    if (mach_vm_region(task, &at, &size, VM_REGION_EXTENDED_INFO, (vm_region_info_t)&info, &n, &object)) break;
    if (!(info.protection & VM_PROT_READ)) continue;
    if (size > (64ull << 20) && info.pages_resident + info.pages_swapped_out == 0) continue;
    looked++;
    for (mach_vm_address_t a = at; a < at + size; a += page * PAGES) {
      mach_vm_size_t left = at + size - a, many = left < page * PAGES ? left / page : PAGES;
      mach_vm_size_t told = many;
      if (mach_vm_page_range_query(task, a, many * page, (mach_vm_address_t)state, &told))
        for (mach_vm_size_t i = 0; i < many; i++) state[i] = VM_PAGE_QUERY_PAGE_PRESENT;
      for (mach_vm_size_t i = 0; i < many;) {
        if (!(state[i] & (VM_PAGE_QUERY_PAGE_PRESENT | VM_PAGE_QUERY_PAGE_PAGED_OUT))) {
          i++;
          continue;
        }
        mach_vm_size_t to = i;
        while (to < many && (state[to] & (VM_PAGE_QUERY_PAGE_PRESENT | VM_PAGE_QUERY_PAGE_PAGED_OUT))) to++;
        mach_vm_address_t from = a + i * page;
        mach_vm_size_t want = (to - i) * page, got = 0;
        i = to;
        if (from != next) kept = 0;
        if (mach_vm_read_overwrite(task, from, want, (mach_vm_address_t)(all + kept), &got) || got == 0) {
          unread += want;
          kept = 0;
          continue;
        }
        bytes += got;
        next = from + got;
        size_t have = kept + got;
        for (int w = 0; w < count; w++)
          for (unsigned char *p = all; (p = memmem(p, have - (size_t)(p - all), words[w], sizes[w])); p++)
            // One that lies wholly in what was kept has been counted.
            if ((size_t)(p - all) + sizes[w] > kept) found++;
        kept = have < LONGEST ? have : LONGEST;
        memmove(all, all + have - kept, kept);
      }
    }
  }
  printf("LOOKED %zu FOUND %d\nMB %llu\nMB not to be read %llu\n", looked, found, bytes >> 20, unread >> 20);
  return 0;
}
