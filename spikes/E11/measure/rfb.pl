#!/usr/bin/perl
# rfb.pl <host:port | socket file> <password file> <what…>: a small client for the guest's own Screen Sharing (RFC 6143,
# the kind of sign-in with one password). what: types | shot <file.bmp> | stream <s> | delay | then any of
# click:<x>,<y> key:<name> text:<characters> wait:<s>, carried out before the picture.
use strict; use warnings; use IO::Socket::INET; use IO::Socket::UNIX; use IO::Select; use Time::HiRes qw(time sleep);
my ($at, $pw, @do) = @ARGV; $| = 1;
my $s = $at =~ m{^/|^[^:]+$} ? IO::Socket::UNIX->new(Peer => $at) : IO::Socket::INET->new(PeerAddr => $at, Timeout => 5);
$s or die "no connection: $!\n"; binmode $s; my $t0 = time;
my $in = ''; my $bytes = 0;
sub get { my $n = shift; while (length($in) < $n) { my $r = sysread($s, $in, 1 << 20, length $in); die "closed after " . length($in) . " bytes\n" unless $r; $bytes += $r }
  return substr($in, 0, $n, '') }
sub put { my $d = join '', @_; while (length $d) { my $w = syswrite($s, $d); die "write: $!\n" unless $w; substr($d, 0, $w, '') } }
print "server " . (get(12) =~ s/\n//r) . "\n"; put("RFB 003.008\n");
my $n = unpack 'C', get(1); if (!$n) { die "refused: " . get(unpack 'N', get(4)) . "\n" }
my @types = unpack 'C*', get($n); print "sign-in kinds @types\n"; exit if ($do[0] // '') eq 'types';
grep { $_ == 2 } @types or die "no sign-in with one password\n"; put(pack 'C', 2);
open my $f, '<', $pw or die "$pw: $!\n"; chomp(my $p = <$f>); my $key = join '', map { pack 'b8', unpack 'B8', $_ } split //, substr($p . "\0" x 8, 0, 8);
my $c = "/tmp/rfb.$$"; open my $o, '>', $c; binmode $o; print $o get(16); close $o;
my $hex = unpack 'H*', $key; my $answer = `/usr/bin/openssl enc -des-ecb -nopad -K $hex -in $c 2>/dev/null`; unlink $c;
length $answer == 16 or die "no DES here\n"; put($answer);
if (my $r = unpack 'N', get(4)) { die "sign-in refused: " . get(unpack 'N', get(4)) . "\n" }
put(pack 'C', 1); my ($w, $h) = unpack 'nn', get(4); get(16); my $name = get(unpack 'N', get(4));
printf "signed in after %.0f ms, screen %dx%d\n", (time - $t0) * 1000, $w, $h;
put(pack 'C x3 CCCC nnn CCC x3', 0, 32, 24, 0, 1, 255, 255, 255, 16, 8, 0); put(pack 'C x n N N', 2, 2, 0, 0xffffff21);
my $screen = "\0" x ($w * $h * 4);
sub ask { put(pack 'CC nnnn', 3, shift, 0, 0, $w, $h) }
# One update: how many points changed. Colours, bells and clipboard texts of the server are passed over.
sub update { my $points = 0;
  while (1) { my $k = unpack 'C', get(1);
    if ($k == 1) { get(1); my (undef, $m) = unpack 'nn', get(4); get(6 * $m); next } if ($k == 2) { next }
    if ($k == 3) { get(3); get(unpack 'N', get(4)); next } die "message $k\n" if $k; last }
  get(1); my $rects = unpack 'n', get(2);
  for (1 .. $rects) { my ($x, $y, $rw, $rh, $e) = unpack 'nnnnN', get(12);
    if ($e == 0xffffff21) { ($w, $h) = ($rw, $rh); $screen = "\0" x ($w * $h * 4); next } die "encoding $e\n" if $e;
    my $d = get($rw * $rh * 4); $points += $rw * $rh;
    for my $i (0 .. $rh - 1) { substr($screen, (($y + $i) * $w + $x) * 4, $rw * 4) = substr($d, $i * $rw * 4, $rw * 4) } }
  return $points }
sub ready { my $t = shift; return length $in || IO::Select->new($s)->can_read($t) }
my %key = (return => 0xff0d, escape => 0xff1b, tab => 0xff09, delete => 0xff08, space => 0x20, command => 0xffeb, shift => 0xffe1, option => 0xffe9, control => 0xffe3,
  left => 0xff51, up => 0xff52, right => 0xff53, down => 0xff54);
sub press { my @k = map { $key{$_} // ord } @_; put(pack 'CC x2 N', 4, 1, $_) for @k; sleep 0.03; put(pack 'CC x2 N', 4, 0, $_) for reverse @k; sleep 0.03 }
while (@do && $do[0] =~ /^(click|key|text|wait):(.*)$/s) { my ($what, $v) = ($1, $2); shift @do;
  if ($what eq 'click') { my ($x, $y) = split /,/, $v; put(pack 'CC nn', 5, $_, $x, $y), sleep 0.08 for 0, 1, 0 }
  elsif ($what eq 'key') { press(split /\+/, $v) } elsif ($what eq 'text') { press($_) for split //, $v } else { sleep $v } }
my $what = shift @do // exit;
if ($what eq 'shot') { my $t = time; ask(0); my $got = 0; $got += update() while $got < $w * $h && ready(5); my $all = 0;
  my %seen; $seen{substr($screen, $_ * 4, 3)}++ for map { $_ * 997 } 0 .. int($w * $h / 997) - 1;
  open my $b, '>', $do[0] or die; binmode $b; print $b 'BM', pack('V vv V V V V vv V6', 54 + length $screen, 0, 0, 54, 40, $w, 2 ** 32 - $h, 1, 32, (0) x 6), $screen; close $b;
  printf "picture of %d points in %.0f ms, %d colours\n", $got, (time - $t) * 1000, scalar keys %seen }
elsif ($what eq 'stream') { ask(0); update(); my ($n, $p, $t, $b) = (0, 0, time, $bytes); while (time - $t < $do[0]) { ask(1); next unless ready($do[0] - time + $t); $p += update(); $n++ }
  printf "%d pictures in %.1f s, %.0f %% of the screen in each, %.1f MB a second\n", $n, time - $t, $n ? 100 * $p / $n / $w / $h : 0, ($bytes - $b) / 1e6 / (time - $t) }
elsif ($what eq 'delay') { ask(0); update(); my @ms; for (1 .. 20) { while (ready(0.4)) { update(); ask(1) } ask(1); my $t = time; put(pack 'CC x2 N', 4, $_, ord 'x') for 1, 0; if (ready(2)) { update(); push @ms, (time - $t) * 1000 } sleep 0.3 }
  @ms = sort { $a <=> $b } @ms; printf "%d of 20, median %.0f ms, second worst %.0f, worst %.0f\n", scalar @ms, @ms ? ($ms[@ms / 2], $ms[-2], $ms[-1]) : (0, 0, 0) }
