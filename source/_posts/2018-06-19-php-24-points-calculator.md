---
title: PHP 24-Game Calculator
tags: [Web, Algorithm]
date: 2018-06-19 00:00:00
---

After learning PHP recently, I built a 24-game calculator across two pages: one for input and one for output.

```php
<html>
 <body>
 <title>24-Game Calculator</title>
 <form action="2.php" method="post">
First <input type="text" name="a">
Second <input type="text" name="b">
Third <input type="text" name="c">
Fourth <input type="text" name="d">
 <input type="submit">
</form>
 </body>
 </html>
```

```php
<html>
 <body>
 <title>Calculation Results</title>
<?php
error_reporting(E_ALL ^ E_NOTICE);   // Disable notices

    $a = $_POST["a"];                // Get input
    $b = $_POST["b"];
    $c = $_POST["c"];
    $d = $_POST["d"];

  set_time_limit(0);
  $values = array($a, $b, $c, $d);   // Store in an array
  $result = 24;

  $list = array();

  echo "<pre>";
  makeValue($values);
  print_r($list);

  function makeValue($values, $set=array())
  {
      $words = array("+", "-", "*", "/");
      if(sizeof($values)==1)
      {
          $set[] = array_shift($values);
          return makeSpecial($set);
      }

      foreach($values as $key=>$value)
      {
          $tmpValues = $values;
          unset($tmpValues[$key]);
          foreach($words as $word)
          {
              makeValue($tmpValues, array_merge($set, array($value, $word)));
          }
      }
  }

  function makeSpecial($set)
  {
      $size = sizeof($set);

      if($size<=3 || !in_array("/", $set) && !in_array("*", $set))
      {
          return makeResult($set);
      }

      for($len=3; $len<$size-1; $len+=2)
      {
          for($start=0; $start<$size-1; $start+=2)
          {
              if(!($set[$start-1]=="*" || $set[$start-1]=="/" || $set[$start+$len]=="*" || $set[$start+$len]=="/"))
                  continue;
              $subSet = array_slice($set, $start, $len);
              if(!in_array("+", $subSet) && !in_array("-", $subSet))
                  continue;
              $tmpSet = $set;
              array_splice($tmpSet, $start, $len-1);
              $tmpSet[$start] = "(".implode("", $subSet).")";
              makeSpecial($tmpSet);
          }
      }
  }

  function makeResult($set)
  {
      global $result, $list;
      $str = implode("", $set);
      @eval("\$num=$str;");
      if($num==$result && !in_array($str, $list))
      $list[] = $str;
  }
  echo "<pre>";
  ?>

  <!-- Return -->
<form action="1.php" method="post">
 Return to previous page:
<input type="submit">
</form>
   </body>
 </html>

```
