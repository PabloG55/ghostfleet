#!/usr/bin/perl
# lib/lease-lock.pl — the lock half of bin/fleet-lease: a sidecar that holds flock(2) locks
# for exactly as long as the process that started it is alive.
#
# WHY A SIDECAR, AND WHY PERL. A lease must be released when its holder exits, and "exits"
# includes SIGKILL, which runs no handler — so the release cannot be code of ours. A kernel
# lock is the one thing the kernel undoes on any exit. flock(1) does not ship on macOS and
# node has no flock at all; perl has flock(2) in core and is on every Mac and every Linux
# this runs on. The node runner (lib/lease.mjs) talks to this over a pipe, and the pipe is
# the tether: when the runner dies by any means, its end of the pipe closes, this reads EOF,
# and exiting drops every lock it holds. Nothing is ever left to clean up after a death,
# which is the property that ps-grepping liveness checks kept failing to have (two of them
# matched their own command line and waited on themselves forever).
#
# One request per line on stdin, one reply per line on stdout:
#   take <path>    ok | busy | err <why>   exclusive, non-blocking; held until drop or exit
#   probe <path>   held | free | gone      try it and let go at once — is anyone alive on it?
#   drop <path>    ok                      let go of one we hold
#   guard <pgid>   ok                      if we reach EOF without `done`, the runner died
#                                          under its job: TERM the job's process group, then
#                                          KILL what is left 5s later, so a kill -9 of the
#                                          runner does not leave an unleased job running on
#   done           ok                      the runner is exiting normally: no guard
#
# A probe of a lock this process holds answers `held`: flock belongs to the open file, and
# the probe opens the file again.
use strict;
use warnings;
use Fcntl qw(:flock O_RDWR O_CREAT);

$| = 1;
# Ctrl-C reaches the whole foreground process group, this included. The runner decides what
# an interrupt means for its job; dying here first would let the lease go while that job is
# still shutting down. EOF and TERM/KILL are the only ways out.
$SIG{INT} = $SIG{HUP} = $SIG{QUIT} = 'IGNORE';

my %held;
my $guard = 0;
while (defined(my $line = <STDIN>)) {
  chomp $line;
  my ($op, $arg) = split / /, $line, 2;
  $arg = '' unless defined $arg;
  if ($op eq 'take') {
    if ($held{$arg}) { print "ok\n"; next }
    my $fh;
    unless (sysopen($fh, $arg, O_RDWR | O_CREAT, 0644)) { print "err $!\n"; next }
    if (flock($fh, LOCK_EX | LOCK_NB)) { $held{$arg} = $fh; print "ok\n" }
    else { close $fh; print "busy\n" }
  } elsif ($op eq 'probe') {
    my $fh;
    unless (sysopen($fh, $arg, O_RDWR)) { print "gone\n"; next }
    if (flock($fh, LOCK_EX | LOCK_NB)) { flock($fh, LOCK_UN); close $fh; print "free\n" }
    else { close $fh; print "held\n" }
  } elsif ($op eq 'drop') {
    if (my $fh = delete $held{$arg}) { flock($fh, LOCK_UN); close $fh }
    print "ok\n";
  } elsif ($op eq 'guard') {
    $guard = ($arg =~ /^[0-9]+$/ && $arg > 1) ? $arg : 0;
    print "ok\n";
  } elsif ($op eq 'done') {
    $guard = 0;
    print "ok\n";
  } else {
    print "err unknown request\n";
  }
}

if ($guard) {
  # The locks are still held while this runs, so nobody is admitted onto a machine the dead
  # runner's job is still loading.
  kill '-TERM', $guard;
  for (1 .. 50) { last unless kill '-ZERO', $guard; select(undef, undef, undef, 0.1) }
  kill '-KILL', $guard if kill '-ZERO', $guard;
}
exit 0;
